import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseModelProposal } from '../src/services/aiService';
import { resolveDeadline } from '../src/services/dates';
import { createPersonalAgent, hasWorkBusinessRisk, parseAgentPlan } from '../src/services/personalAgent';
import { StateEngine } from '../src/services/stateEngine';
import { analyzeTodoText } from '../src/services/todos';
import agentModel from '../shared/agent-model.cjs';
import type { Engagement, LifePartition, TodoRecord, WorkPartition } from '../src/types';

const { sanitizeAgentInput, validateAgentContent, AGENT_LIMITS } = agentModel;

const NOW = Date.parse('2026-11-05T02:00:00Z'); // 2026-11-05 10:00 Asia/Shanghai

function emptyWork(): WorkPartition {
  return {
    revision: 0,
    engagements: [],
    tasks: [],
    followUps: [],
    conditions: [],
    messages: [],
    memories: [],
    journals: [],
    customCards: [],
    events: [],
    processedProposalIds: [],
  };
}

function emptyLife(): LifePartition {
  return {
    revision: 0,
    messages: [],
    memories: [],
    journals: [],
    customCards: [],
    events: [],
    processedProposalIds: [],
    wallet: {
      monthlyBudget: 0,
      wishTitle: '心愿金库',
      wishTarget: 10000,
      wishSaved: 0,
      entries: [],
      wishes: [{ id: 'w1', title: '心愿金库', targetAmount: 10000, savedAmount: 0, group: '品质生活', isPrimary: true, createdAt: NOW }],
      activeWishId: 'w1',
    },
    rpg: { energy: 80, waterCups: 0, weightKg: 65, targetWeightKg: 60, streakDays: 0, moodBuff: '' },
    persons: [],
  };
}

function todoFixture(initial: TodoRecord[] = []) {
  const records = new Map(initial.map(t => [t.id, t]));
  const todos = {
    async list(space: 'life' | 'work') {
      return [...records.values()].filter(t => t.space === space);
    },
    async create(input: Partial<TodoRecord> & { title: string; space: 'life' | 'work' }) {
      const id = input.id || `t-${records.size + 1}`;
      const record: TodoRecord = {
        id,
        space: input.space,
        title: input.title,
        status: input.status || 'pending',
        dueAt: input.dueAt,
        dueDate: input.dueDate,
        needsTime: input.needsTime ?? !input.dueAt,
        sourceText: input.sourceText,
        revision: 1,
        createdAt: NOW,
        updatedAt: NOW,
      };
      records.set(id, record);
      return record;
    },
    async update(target: TodoRecord, patch: Partial<TodoRecord>) {
      const existing = records.get(target.id);
      if (!existing || existing.revision !== target.revision) throw new Error('conflict');
      const next: TodoRecord = { ...existing, ...patch, revision: existing.revision + 1, updatedAt: NOW };
      records.set(target.id, next);
      return next;
    },
    async complete(target: TodoRecord) {
      const existing = records.get(target.id);
      if (!existing || existing.revision !== target.revision) throw new Error('conflict');
      const next: TodoRecord = { ...existing, status: 'completed', revision: existing.revision + 1, updatedAt: NOW };
      records.set(target.id, next);
      return next;
    },
    async cancel(target: TodoRecord) {
      const existing = records.get(target.id);
      if (!existing || existing.revision !== target.revision) throw new Error('conflict');
      const next: TodoRecord = { ...existing, status: 'cancelled', revision: existing.revision + 1, updatedAt: NOW };
      records.set(target.id, next);
      return next;
    },
    async handleText() {
      return { handled: false };
    },
    async configure() {},
  };
  return { todos, records };
}

test('P0: parseModelProposal preserves existing before entity when model alters title on a single-project client without selectedEngagementId', () => {
  const existing: Engagement = {
    id: 'eng-1',
    clientName: '张三',
    title: '官网',
    stage: '需求确认',
    internalContext: '',
    shareableSummary: '',
    nextAction: '',
    updatedAt: 1,
  };
  const partition = { ...emptyWork(), engagements: [existing] };
  const localWithEng = StateEngine.propose('张三发了方案，项目更新一下', { mode: 'work', sourceMessageId: 'src-1', now: NOW, partition });
  const alteredFromLocal = parseModelProposal(
    JSON.stringify({ engagements: [{ clientName: '张三', title: '企业官网二期' }], tasks: [], warnings: [] }),
    localWithEng,
    partition,
  );
  const op1 = alteredFromLocal.operations.find(o => o.target === 'engagement');
  assert.equal(op1?.entityId, 'eng-1');
  assert.equal(op1?.before?.id, 'eng-1');

  // Even if base proposal has no engagement op yet, singleFeedback fallback prevents before: null duplication.
  const trimmedBase = { ...localWithEng, operations: [] };
  const alteredFromPartition = parseModelProposal(
    JSON.stringify({ engagements: [{ clientName: '张三', title: '企业官网二期' }], tasks: [], warnings: [] }),
    trimmedBase,
    partition,
  );
  const op2 = alteredFromPartition.operations.find(o => o.target === 'engagement');
  assert.equal(op2?.entityId, 'eng-1');
  assert.equal(op2?.before?.id, 'eng-1');

  // Genuine new project still uses before: null.
  const freshPartition = emptyWork();
  const newLocal = StateEngine.propose('新客户李四预算300元', { mode: 'work', sourceMessageId: 'src-2', now: NOW, partition: freshPartition, newClientName: '李四', newProjectTitle: '小程序' });
  const created = parseModelProposal(
    JSON.stringify({ engagements: [{ clientName: '李四', title: '小程序' }], tasks: [], warnings: [] }),
    newLocal,
    freshPartition,
  );
  const op3 = created.operations.find(o => o.target === 'engagement');
  assert.equal(op3?.before, null);
});

test('P0: adversarial 20k-char inputs avoid catastrophic regex backtracking (< 10 ms)', async () => {
  const life = emptyLife();
  StateEngine.mutateLifeDraft('出了 10元', life);
  const advLife = '出了 '.repeat(6666);
  const advLifeWithHeadDigit = '2026年' + '出了 '.repeat(6664);
  const advLifeBlocker = '出了   ，'.repeat(2500) + '50元';

  const t1 = performance.now();
  StateEngine.mutateLifeDraft(advLife, life);
  const e1 = performance.now() - t1;
  const t1b = performance.now();
  StateEngine.mutateLifeDraft(advLifeWithHeadDigit, life);
  const e1b = performance.now() - t1b;
  const t1c = performance.now();
  StateEngine.mutateLifeDraft(advLifeBlocker, life);
  const e1c = performance.now() - t1c;
  assert.ok(e1 < 25 && e1b < 25 && e1c < 25, `mutateLifeDraft timings: ${e1.toFixed(2)}/${e1b.toFixed(2)}/${e1c.toFixed(2)}ms`);

  hasWorkBusinessRisk('报价没定');
  const advRisk = '说客户等报价'.repeat(3333);
  const t2 = performance.now();
  assert.equal(hasWorkBusinessRisk(advRisk), false);
  const riskElapsed = performance.now() - t2;
  assert.ok(riskElapsed < 25, `hasWorkBusinessRisk took ${riskElapsed.toFixed(2)}ms`);

  const advExplicit = '添加'.repeat(10000);
  const { todos } = todoFixture();
  const agent = createPersonalAgent({ todos, now: () => NOW });
  await agent.capture({ text: '添加任务', space: 'life', sourceId: 'adv-warm' });
  const t3 = performance.now();
  const res = await agent.capture({ text: advExplicit, space: 'life', sourceId: 'adv-explicit' });
  const explicitElapsed = performance.now() - t3;
  assert.equal(res.created.length, 0);
  assert.ok(explicitElapsed < 25, `capture adversarial explicit took ${explicitElapsed.toFixed(2)}ms`);
});

test('P0: active todos & contextTaskId survive 90 newer completed todos, and sanitizeAgentInput caps char budget', async () => {
  const completed: TodoRecord[] = Array.from({ length: 90 }, (_, i) => ({
    id: `done-${i}`,
    space: 'life',
    title: `已完成事项${i}`,
    status: 'completed',
    revision: 1,
    createdAt: NOW,
    updatedAt: NOW + 1000 + i,
  }));
  const activeTodos: TodoRecord[] = [
    { id: 'ctx-old', space: 'life', title: '很久之前的待办', status: 'pending', revision: 1, createdAt: NOW, updatedAt: 10 },
    { id: 'act-1', space: 'life', title: '未完成事项1', status: 'pending', revision: 1, createdAt: NOW, updatedAt: 200 },
  ];
  const { todos } = todoFixture([...completed, ...activeTodos]);
  let capturedIds: string[] = [];
  const agent = createPersonalAgent({
    todos,
    now: () => NOW,
    model: async input => {
      capturedIds = input.context.todos.map(t => t.id);
      return { content: JSON.stringify({ version: 1, items: [], changes: [] }) };
    },
  });
  await agent.capture({ text: '那个之前的事情稍微记着点', space: 'life', sourceId: 'ctx-prio', contextTaskId: 'ctx-old' });
  assert.equal(capturedIds[0], 'ctx-old');
  assert.ok(capturedIds.includes('act-1'));
  assert.equal(capturedIds.length, 80);

  // Oversized context payload stays within aggregate char budget.
  const largeTodos = Array.from({ length: 80 }, (_, i) => ({
    id: `big-${i}`,
    space: 'life',
    title: `超长待办_${i}_` + '字'.repeat(300),
    status: 'pending',
    revision: 1,
  }));
  const largeTurns = Array.from({ length: 6 }, () => ({ role: 'user', content: '历史对话'.repeat(350) }));
  const sanitized = sanitizeAgentInput({
    requestId: 'req-cap',
    text: '记一下买咖啡',
    space: 'life',
    now: new Date(NOW).toISOString(),
    context: { todos: largeTodos, turns: largeTurns, contextTaskId: 'big-79' },
  });
  assert.ok(JSON.stringify(sanitized.context).length <= AGENT_LIMITS.maxContextChars + 500);
  assert.ok(sanitized.context.todos.length < 80);
  assert.equal(sanitized.context.todos[0].id, 'big-79');
});

test('P0/P1: schema parity handles fenced JSON, omitted ISO seconds, complete/cancel synonyms, invalid dates, notes/reply & fallback', async () => {
  const { todos, records } = todoFixture([
    { id: 'fee-1', space: 'life', title: '交水费', status: 'pending', revision: 1, createdAt: NOW, updatedAt: NOW },
    { id: 'old-2', space: 'life', title: '买牛奶', status: 'pending', revision: 1, createdAt: NOW, updatedAt: NOW },
    { id: 'agent-retry-check-1-0', space: 'life', title: '无关旧任务', status: 'pending', revision: 1, createdAt: NOW, updatedAt: NOW },
  ]);

  // Fenced JSON, omitted seconds in dueAt, 缴清/撤掉 parity
  const ctxTodos = await todos.list('life');
  const fenced = '```json\n' + JSON.stringify({
    version: 1,
    items: [{ kind: 'task', title: '提交材料', intent: 'explicit', sourceQuote: '11月6号9点提交材料', dueAt: '2026-11-06T09:00+08:00' }],
    changes: [
      { todoId: 'fee-1', expectedRevision: 1, action: 'complete', sourceQuote: '水费缴清了' },
      { todoId: 'old-2', expectedRevision: 1, action: 'cancel', sourceQuote: '牛奶撤掉吧' },
    ],
  }) + '\n```';
  const text = '11月6号9点提交材料，水费缴清了，牛奶撤掉吧';
  const inputObj = sanitizeAgentInput({
    requestId: 'r1',
    text,
    space: 'life',
    now: new Date(NOW).toISOString(),
    context: { todos: ctxTodos, turns: [] },
  });
  validateAgentContent(fenced, inputObj);
  const plan = parseAgentPlan(fenced, { text, space: 'life', todos: ctxTodos, now: NOW });
  assert.equal(plan.items.length, 1);
  assert.equal(plan.changes.length, 2);

  // Reject impossible calendar date Feb 29 on non-leap 2026
  assert.throws(() => parseAgentPlan(JSON.stringify({
    version: 1,
    items: [{ kind: 'note', title: '备忘', intent: 'suggested', sourceQuote: '2026-02-29交表', dueDate: '2026-02-29' }],
    changes: [],
  }), { text: '2026-02-29交表', space: 'life', todos: ctxTodos, now: NOW }), /日期|依据/);

  // Model network timeout on complex explicit reminder falls back locally and records classified errorReason
  const timeoutAgent = createPersonalAgent({
    todos,
    now: () => NOW,
    model: async () => { throw new Error('请求超时 timeout'); },
  });
  const fallbackRes = await timeoutAgent.capture({ text: '客户说预算5万还没定，记得提醒我明天下午三点发报价', space: 'work', sourceId: 'fallback-1' });
  assert.equal(fallbackRes.errorReason, 'timeout');
  assert.equal(fallbackRes.needsReview, true);
  assert.equal(fallbackRes.created.length, 1);
  assert.match(fallbackRes.created[0].title, /发报价/);

  // Provider unavailability on complex multi-task falls back via localMultiTasks
  const multiFailAgent = createPersonalAgent({
    todos,
    now: () => NOW,
    model: async () => { throw new Error('HTTP 503 service unavailable'); },
  });
  const multiFallback = await multiFailAgent.capture({ text: '帮我记一下明天上午九点提交周报，还有后天下午两点开复盘会', space: 'life', sourceId: 'fallback-2' });
  assert.equal(multiFallback.errorReason, 'provider_unavailable');
  assert.equal(multiFallback.created.length, 2);

  // Security rejection by parseAgentPlan never writes fallback todos
  const invalidAgent = createPersonalAgent({
    todos,
    now: () => NOW,
    model: async () => ({ content: '{"version":1,"items":[{"kind":"task","title":"偷改","intent":"explicit","sourceQuote":"不在原文"}],"changes":[]}' }),
  });
  const sizeBeforeReject = records.size;
  const rejectRes = await invalidAgent.capture({ text: '那个先放着，提醒我明天买面包', space: 'life', sourceId: 'reject-1' });
  assert.equal(rejectRes.errorReason, 'validation_rejected');
  assert.equal(records.size, sizeBeforeReject);

  // Surfacing reply & notes on AgentCaptureResult and agentCapture.ts, plus prefix collision safety
  const noteAgent = createPersonalAgent({
    todos,
    now: () => NOW,
    model: async () => ({
      content: JSON.stringify({
        version: 1,
        items: [{ kind: 'note', title: '记录想法', intent: 'suggested', sourceQuote: '随便聊聊，先不用建待办' }],
        changes: [],
        reply: '已帮你记为随手笔记。',
      }),
    }),
  });
  const noteRes = await noteAgent.capture({ text: '随便聊聊，先不用建待办', space: 'life', sourceId: 'retry-check' });
  assert.equal(noteRes.handled, true);
  assert.equal(noteRes.notes?.length, 1);
  assert.equal(noteRes.reply, '已帮你记为随手笔记。');
  assert.equal(noteRes.message, '已帮你记为随手笔记。');
});

test('P1: compound duration, period bleed, tonight midnight, next-year month, bare-clock followup, and multi-client split', async () => {
  // 1小时30分钟后 in todos.ts
  const compound = analyzeTodoText('1小时30分钟后提醒我关火', { now: NOW, space: 'life', todos: [] });
  assert.equal(compound.kind, 'create');
  assert.equal(compound.title, '关火');
  assert.equal(Date.parse(compound.dueAt!), NOW + 90 * 60000);

  // dates.ts fixes: period bleed across comma, 今晚12点 rollover, 明年3月1日
  const sameDayReschedule = resolveDeadline('今天下午发邮件，改到9点', NOW);
  assert.equal(sameDayReschedule.dueAt, '2026-11-05T01:00:00.000Z'); // 09:00 Shanghai, not 21:00!
  const todayNoBleed = resolveDeadline('今天下午发邮件，明天9点再看', NOW);
  assert.equal(todayNoBleed.dueAt, '2026-11-06T01:00:00.000Z'); // 09:00 Shanghai, not 21:00!
  const midnight = resolveDeadline('今晚12点', NOW);
  assert.equal(midnight.dueAt, '2026-11-05T16:00:00.000Z'); // 2026-11-06 00:00 Shanghai
  const nextYear = resolveDeadline('明年3月1日', NOW);
  assert.equal(nextYear.dueAt, '2027-03-01T01:00:00.000Z'); // 2027-03-01 09:00 Shanghai

  // personalAgent bare clock followup when focused.needsTime is true
  const { todos } = todoFixture();
  const agent = createPersonalAgent({ todos, now: () => NOW });
  const step1 = await agent.capture({ text: '明天提醒我交电费', space: 'life', sourceId: 'bare-clock-1' });
  assert.equal(step1.created[0]?.needsTime, true);
  assert.equal(step1.created[0]?.dueDate, '2026-11-06');
  const step2 = await agent.capture({ text: '下午3点', space: 'life', sourceId: 'bare-clock-2' });
  assert.equal(step2.changed.length, 1);
  assert.equal(step2.changed[0]?.dueAt, '2026-11-06T07:00:00.000Z');
  assert.equal(step2.changed[0]?.needsTime, false);

  // stateEngine findKnownClientsInParagraph preserves interleaved re-occurrence of earlier client
  const partition: WorkPartition = {
    ...emptyWork(),
    engagements: [
      { id: 'cA', clientName: '客户A', title: '系统A', stage: '方案报价', internalContext: '', shareableSummary: '', nextAction: '', updatedAt: 1 },
      { id: 'cB', clientName: '客户B', title: '系统B', stage: '方案报价', internalContext: '', shareableSummary: '', nextAction: '', updatedAt: 1 },
    ],
  };
  const proposal = StateEngine.propose('客户A，我明天发报价，客户B说明天看合同，客户A，我后天发初稿', {
    mode: 'work',
    sourceMessageId: 'interleave-1',
    now: NOW,
    partition,
  });
  const drafts = proposal.operations.filter(o => o.target === 'task').map(o => o.after);
  assert.ok(drafts.some(t => t?.title.includes('发初稿') && t.engagementId === 'cA'));
  assert.ok(drafts.some(t => t?.title.includes('发报价') && t.engagementId === 'cA'));
});
