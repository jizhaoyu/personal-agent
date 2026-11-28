import type { AppLanguage, AppSettings, Message, MemoryItem, WorkspaceMode, StateMutationReceipt, Engagement, ProjectTaskItem, ProposedChangeSet, WorkPartition, AlignmentDraft, FollowUpItem, WorkOperation } from '../types';
import {
  StateEngine,
  hasClockExpression,
  hasConfirmedWonClause,
  hasExplicitBudgetUnit,
  hasHypotheticalFraming,
  hasNonHypotheticalContent,
  hasWonStageBlocker,
  isItemDateUncertain,
  isScopedBudgetUncertain,
} from './stateEngine';
import { isValidCalendarDate, isValidTimestamp, resolveDeadline, shanghaiDateKey } from './dates';
import { formatBudgetAmount, formatShanghaiTime } from '../i18n/domain';
import { cloneJson } from './nlp/clone';
import { normalizeTitleKey } from './nlp/titleMatch';

export interface AlignmentBoundaryProof {
  allowedFields: string[];
  withheldFields: string[];
  internalNotesWithheld: boolean;
  internalNotesChars: number;
  unselectedTaskCount: number;
  budgetWithheld: boolean;
}

export function inspectAlignmentBoundary(
  engagement: Engagement,
  tasks: ProjectTaskItem[],
  selectedIds: string[],
  includeBudget = false,
  lang: AppLanguage = 'zh-CN',
): AlignmentBoundaryProof {
  const projectTasks = tasks.filter(t => t.engagementId === engagement.id);
  const selectedCount = projectTasks.filter(t => selectedIds.includes(t.id)).length;
  const unselectedTaskCount = Math.max(0, projectTasks.length - selectedCount);
  const internalNotesChars = (engagement.internalContext || '').trim().length;
  const internalNotesWithheld = internalNotesChars > 0;
  const budgetWithheld = !includeBudget;
  const budgetText = engagement.budgetAmount !== undefined ? formatBudgetAmount(engagement.budgetAmount, lang) : '';
  const allowedFields = lang === 'en'
    ? [
        `Client & project (${engagement.clientName} · ${engagement.title})`,
        'Shareable summary (edited & reviewed by sender)',
        ...(includeBudget && engagement.budgetAmount !== undefined ? [`Budget reference (${budgetText})`] : []),
        ...(selectedCount > 0 ? [`Selected pending actions (${selectedCount})`] : []),
      ]
    : [
        `客户与项目名称（${engagement.clientName} · ${engagement.title}）`,
        '外发摘要（经发送者编辑审阅）',
        ...(includeBudget && engagement.budgetAmount !== undefined ? [`预算参考（${budgetText}）`] : []),
        ...(selectedCount > 0 ? [`已勾选待核对行动（${selectedCount} 项）`] : []),
      ];
  const withheldFields = lang === 'en'
    ? [
        internalNotesWithheld
          ? `Internal notes withheld (${internalNotesChars} chars excluded)`
          : 'Internal notes (empty, isolated by default)',
        ...(budgetWithheld ? ['Project budget hidden (excluded by default)'] : []),
        ...(unselectedTaskCount > 0 ? [`Unselected internal todos excluded (${unselectedTaskCount})`] : []),
        'Raw transcripts & Life space data (never shared)',
      ]
    : [
        internalNotesWithheld ? `内部备注已拦截（${internalNotesChars} 字不外发）` : '内部备注（空，默认隔离不外发）',
        ...(budgetWithheld ? ['项目预算已隐藏（默认不选入外发草稿）'] : []),
        ...(unselectedTaskCount > 0 ? [`未勾选内部待办已拦截（${unselectedTaskCount} 项不外发）`] : []),
        '原始沟通全文与生活空间资料（零外发）',
      ];
  return {
    allowedFields,
    withheldFields,
    internalNotesWithheld,
    internalNotesChars,
    unselectedTaskCount,
    budgetWithheld,
  };
}

export interface ProposalContextBoundaryProof {
  space: WorkspaceMode;
  scopedProjectCount: number;
  isolatedInternalNoteCount: number;
  crossSpaceIsolated: true;
}

function getOperationEngagementId(op: WorkOperation): string | undefined {
  if (op.target === 'engagement') return op.entityId;
  if (op.target === 'task' || op.target === 'followup' || op.target === 'condition') {
    return op.after?.engagementId || op.before?.engagementId;
  }
  if (op.target === 'artifact') {
    return op.after?.projectId || op.before?.projectId;
  }
  return undefined;
}

export function inspectProposalContextBoundary(proposal: ProposedChangeSet, engagements: Engagement[]): ProposalContextBoundaryProof {
  const touchedIds = new Set(proposal.operations.map(getOperationEngagementId).filter((id): id is string => Boolean(id)));
  const scopedProjects = engagements.filter(e => touchedIds.has(e.id));
  const isolatedInternalNoteCount = engagements.filter(e => (e.internalContext || '').trim().length > 0).length;
  return {
    space: proposal.mode,
    scopedProjectCount: scopedProjects.length || (touchedIds.size > 0 ? touchedIds.size : 0),
    isolatedInternalNoteCount,
    crossSpaceIsolated: true,
  };
}

export function createAlignmentDraft(
  engagement: Engagement,
  tasks: ProjectTaskItem[],
  selectedIds: string[],
  includeBudget = false,
  lang: AppLanguage = 'zh-CN',
): AlignmentDraft {
  const draft: AlignmentDraft = {
    title: lang === 'en' ? 'Communication Notes Draft / Pending Client Confirmation' : '沟通纪要草稿 / 待对方确认',
    clientName: engagement.clientName,
    projectTitle: engagement.title,
    summary: engagement.shareableSummary,
    actions: tasks.filter(t => t.engagementId === engagement.id && selectedIds.includes(t.id)).map(t => ({ title: t.title, ...(t.dueAt ? { dueAt: t.dueAt } : {}) })),
  };
  if (includeBudget && engagement.budgetAmount !== undefined) draft.budgetAmount = engagement.budgetAmount;
  return draft;
}

export function chinaTime(value: string | number, lang: AppLanguage = 'zh-CN'): string {
  return formatShanghaiTime(value, lang);
}

export function alignmentText(draft: AlignmentDraft, lang: AppLanguage = 'zh-CN'): string {
  if (lang === 'en') {
    const title = draft.title === '沟通纪要草稿 / 待对方确认'
      ? 'Communication Notes Draft / Pending Client Confirmation'
      : draft.title;
    return [
      title,
      `Client: ${draft.clientName}`,
      `Project: ${draft.projectTitle}`,
      draft.summary && `Summary:\n${draft.summary}`,
      draft.budgetAmount !== undefined && `Budget Reference: ${formatBudgetAmount(draft.budgetAmount, 'en')}`,
      draft.actions.length > 0 && `Pending Actions:\n${draft.actions.map(t => `• ${t.title}${t.dueAt ? ` (${chinaTime(t.dueAt, 'en')} Asia/Shanghai)` : ' (Time TBD)'}`).join('\n')}`,
      'Please review the notes above. Final terms remain subject to mutual confirmation.',
      'Compiled with Looma · Reviewed by sender',
    ].filter(Boolean).join('\n\n');
  }
  return [draft.title, `客户：${draft.clientName}`, `项目：${draft.projectTitle}`, draft.summary && `讨论摘要：\n${draft.summary}`, draft.budgetAmount !== undefined && `预算参考：¥${draft.budgetAmount.toLocaleString('zh-CN')}`, draft.actions.length > 0 && `待核对行动：\n${draft.actions.map(t => `• ${t.title}${t.dueAt ? `（${chinaTime(t.dueAt, 'zh-CN')}，北京时间）` : '（时间待确认）'}`).join('\n')}`, '请对方核对上述记录；如有偏差，以双方后续确认为准。', '由 Looma 整理 · 内容经发送者审阅'].filter(Boolean).join('\n\n');
}

export function getDueTasks(tasks: ProjectTaskItem[], now = Date.now()): ProjectTaskItem[] {
  return tasks.filter(t => !t.done && t.dueAt && Number.isFinite(Date.parse(t.dueAt)) && Date.parse(t.dueAt) <= now).sort((a, b) => Date.parse(a.dueAt!) - Date.parse(b.dueAt!));
}

const stages = ['初步接触', '需求确认', '方案报价', '商务谈判', '赢单成交'];
const PRIVATE_OR_FORBIDDEN_FIELDS = new Set([
  'internalContext', 'internalBottomLine', 'painPoints', 'apiKey', 'secret', 'password', 'token', 'reviewAt', 'lifeVault', 'tool_calls',
]);
function assertRecordObject(value: unknown): asserts value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('模型结构无效，请使用本地预览或重试。');
}
function sanitizeFields(value: Record<string, unknown>, allowed: string[], warnings: string[]): Record<string, unknown> {
  const sanitized: Record<string, unknown> = {};
  for (const key of Object.keys(value)) {
    if (PRIVATE_OR_FORBIDDEN_FIELDS.has(key)) throw new Error('模型包含不支持的字段，已拒绝该结果。');
    if (allowed.includes(key)) sanitized[key] = value[key];
    else warnings.push('模型返回了额外参考字段，已忽略未采纳。');
  }
  return sanitized;
}
function requiredTextField(value: unknown, name: string): string {
  if (typeof value !== 'string' || value.length > 4000 || !value.trim()) throw new Error(`模型的${name}无效，请重新核对。`);
  return value.trim();
}
function optionalTextField(value: unknown, name: string): string | undefined {
  if (value === undefined) return undefined;
  return requiredTextField(value, name);
}
const optionalStringId = (value: unknown, name: string): string | undefined => optionalTextField(value, name);

export function parseModelProposal(content: string, base: ProposedChangeSet, partition: WorkPartition, selectedEngagementId?: string): ProposedChangeSet {
  if (base.mode !== 'work' || content.length > 50000) throw new Error('模型结果范围无效。');
  const clean = content.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  let rawData: unknown;
  try { rawData = JSON.parse(clean); } catch { throw new Error('模型没有返回有效 JSON，业务数据未修改。'); }
  assertRecordObject(rawData);
  const salvageWarnings: string[] = [];
  const deferredRejections: string[] = [];
  const data = sanitizeFields(rawData, ['engagements', 'tasks', 'followups', 'warnings'], salvageWarnings);
  if (!Array.isArray(data.engagements) || !Array.isArray(data.tasks) || data.engagements.length > 20 || data.tasks.length > 40 ||
      (data.followups !== undefined && (!Array.isArray(data.followups) || data.followups.length > 40)) ||
      !Array.isArray(data.warnings) || data.warnings.some((w: unknown) => typeof w !== 'string' || w.length > 1000)) throw new Error('模型候选列表无效。');
  const modelWarnings = data.warnings as string[];
  const followupsList = (data.followups as unknown[] | undefined) || [];
  if (base.clarification && (data.engagements.length || data.tasks.length || followupsList.length)) throw new Error('请先明确沟通归属，模型不能替你猜测客户或项目。');
  if (!hasNonHypotheticalContent(base.sourceText) && (data.engagements.length || data.tasks.length)) throw new Error('原文含假设，已保留本地候选，请只确认明确事实。');
  if (hasHypotheticalFraming(base.sourceText) && (data.engagements.length || data.tasks.length)) {
    salvageWarnings.push('原文含假设片段，已仅核对明确事实并忽略未确认推断。');
  }
  const operations: ProposedChangeSet['operations'] = [];
  const proposedEngagements: Engagement[] = [];
  let cleanModelItemCount = 0;
  for (const [i, rawItem] of data.engagements.entries()) {
    assertRecordObject(rawItem);
    const item = sanitizeFields(rawItem, ['id', 'clientName', 'title', 'budgetAmount', 'stage', 'shareableSummary', 'nextAction'], salvageWarnings);
    const itemId = optionalStringId(item.id, '项目ID');
    const clientName = requiredTextField(item.clientName, '客户名称');
    const title = requiredTextField(item.title, '项目名称');
    const local = base.operations.find(operation => operation.target === 'engagement' && operation.after?.clientName === clientName);
    const localProject = local?.target === 'engagement' ? local.after : undefined;
    const candidates = partition.engagements.filter(e => e.clientName === clientName && e.title === title);
    const clientProjects = partition.engagements.filter(e => e.clientName === clientName);
    if (clientProjects.length > 1 && !selectedEngagementId && !base.sourceText.includes(title)) throw new Error('同一客户有多个项目，请先选择目标项目或在原文中明确新项目名称。');
    if (candidates.length > 1 && !itemId) throw new Error('存在同名项目，请先选择目标项目。');
    // Fallback via localBefore or unique existing client project so title edits never emit before: null on existing IDs.
    const localBefore = local?.target === 'engagement' && local.before
      ? partition.engagements.find(e => e.id === local.before!.id) || local.before
      : undefined;
    const singleFallback = !localProject && clientProjects.length === 1 && !selectedEngagementId ? clientProjects[0] : undefined;
    const before = itemId
      ? partition.engagements.find(e => e.id === itemId)
      : candidates[0] || clientProjects.find(e => e.id === selectedEngagementId) || localBefore || singleFallback;
    if (!before && !localProject) throw new Error('模型提出了本地归属核对之外的新客户项目，请先明确客户和项目。');
    if (itemId && ((!before && localProject?.id !== itemId) || (before && before.clientName !== clientName))) throw new Error('模型引用了未知或不匹配的客户项目。');
    if (selectedEngagementId && (before?.id || localProject?.id) !== selectedEngagementId) throw new Error('模型试图更新选定目标之外的项目。');
    if (item.budgetAmount !== undefined && (typeof item.budgetAmount !== 'number' || !Number.isFinite(item.budgetAmount) || item.budgetAmount < 0 || item.budgetAmount > 1e12)) throw new Error('模型预算金额无效。');
    const validBudgetAmount = typeof item.budgetAmount === 'number' ? item.budgetAmount : undefined;
    let budgetRejected = false;
    if (validBudgetAmount !== undefined && isScopedBudgetUncertain(base.sourceText, validBudgetAmount)) {
      budgetRejected = true;
      deferredRejections.push('原文预算尚未确认，已拒绝模型的确定金额。');
      salvageWarnings.push('原文预算尚未确认，已忽略模型的确定金额，请核对。');
    }
    if (!budgetRejected && validBudgetAmount !== undefined && validBudgetAmount !== before?.budgetAmount) {
      if (!hasExplicitBudgetUnit(base.sourceText) || base.warnings.some(w => /金额缺少单位/.test(w))) throw new Error('原文金额缺少明确单位，模型不能补全为人民币金额。');
      const localMatch = base.operations.find(op => op.target === 'engagement' && op.after && op.after.clientName === clientName);
      if (localMatch?.target === 'engagement' && localMatch.after?.budgetAmount !== undefined && localMatch.after.budgetAmount !== before?.budgetAmount && localMatch.after.budgetAmount !== validBudgetAmount) throw new Error('模型金额与本地明确金额不一致，请使用本地预览核对。');
    }
    let stageRejected = false;
    if (item.stage !== undefined && (typeof item.stage !== 'string' || !stages.includes(item.stage))) {
      stageRejected = true;
      deferredRejections.push('模型项目阶段无效。');
      salvageWarnings.push('模型返回了未识别的项目阶段，已保留原阶段。');
    } else if (item.stage === '赢单成交' && !hasConfirmedWonClause(base.sourceText) && hasWonStageBlocker(base.sourceText)) {
      stageRejected = true;
      deferredRejections.push('原文尚未确认成交，已拒绝模型的成交推断。');
      salvageWarnings.push('原文尚未确认成交，已拦截成交阶段推进，请核对。');
    }
    const after: Engagement = { ...(before || localProject || { id: `${base.sourceMessageId}-model-e${i}`, clientName, title, stage: '初步接触', internalContext: '', shareableSummary: '', nextAction: '', updatedAt: base.createdAt }), clientName, title, updatedAt: base.createdAt };
    let appliedFieldCount = !before || title !== before.title ? 1 : 0;
    if (!budgetRejected && validBudgetAmount !== undefined) { after.budgetAmount = validBudgetAmount; appliedFieldCount++; }
    if (!stageRejected && typeof item.stage === 'string') { after.stage = item.stage as Engagement['stage']; appliedFieldCount++; }
    for (const key of ['shareableSummary', 'nextAction'] as const) { const value = optionalTextField(item[key], key); if (value !== undefined) { after[key] = value; appliedFieldCount++; } }
    if (operations.some(op => op.entityId === after.id)) throw new Error('模型重复修改同一项目，请重新核对。');
    if (appliedFieldCount > 0) {
      operations.push({ target: 'engagement', entityId: after.id, before: before || null, after });
      proposedEngagements.push(after);
      if (!budgetRejected && !stageRejected) cleanModelItemCount++;
    }
  }
  for (const [i, rawItem] of data.tasks.entries()) {
    assertRecordObject(rawItem);
    const item = sanitizeFields(rawItem, ['id', 'engagementId', 'title', 'dueAt', 'sourceDeadlineText'], salvageWarnings);
    const itemId = optionalStringId(item.id, '行动ID');
    const title = requiredTextField(item.title, '行动标题');
    if (base.operations.some(operation => operation.target === 'followup' && operation.after?.kind === 'waiting' && normalizeTitleKey(operation.after.title) === normalizeTitleKey(title))) throw new Error('模型把明确由客户处理的事项改成了我方行动，请使用本地候选核对责任。');
    const before = itemId ? partition.tasks.find(t => t.id === itemId) : undefined;
    if (itemId && !before) throw new Error('模型引用了未知待办。');
    let engagementId = optionalStringId(item.engagementId, '项目ID') ?? before?.engagementId;
    if (!engagementId && proposedEngagements.length === 1) engagementId = proposedEngagements[0].id;
    if (!engagementId) engagementId = selectedEngagementId;
    const validEngagements = [...partition.engagements, ...proposedEngagements, ...base.operations.filter(op => op.target === 'engagement' && op.after).map(op => op.after as Engagement)];
    if (engagementId && !validEngagements.some(e => e.id === engagementId)) throw new Error('模型待办缺少有效项目关联。');
    if (selectedEngagementId && engagementId !== selectedEngagementId) throw new Error('模型试图修改选中项目之外的行动。');
    if (before && before.engagementId !== engagementId) throw new Error('模型试图改变已有行动的项目归属。');
    if (item.dueAt !== undefined && !isValidTimestamp(item.dueAt)) throw new Error('模型待办日期无效，必须明确时区。');
    const deadlineText = optionalTextField(item.sourceDeadlineText, '原始日期');
    let dueAtRejected = false;
    if (item.dueAt !== undefined && isItemDateUncertain(base.sourceText, title, deadlineText)) {
      dueAtRejected = true;
      deferredRejections.push('原文时间尚未确认，模型不能生成确定的提醒时间。');
      salvageWarnings.push('部分行动日期尚未确认，已移除不确定提醒时间。');
    }
    const after: ProjectTaskItem = { ...(before || { id: `${base.sourceMessageId}-model-t${i}`, title, assignee: '我', deadline: '', priority: 'medium', done: false }), title, ...(engagementId ? { engagementId } : {}), ...(!dueAtRejected && typeof item.dueAt === 'string' ? { dueAt: new Date(item.dueAt).toISOString() } : {}), ...(deadlineText !== undefined ? { sourceDeadlineText: deadlineText, deadline: deadlineText } : {}) };
    if (operations.some(op => op.entityId === after.id)) throw new Error('模型重复修改同一待办。');
    operations.push({ target: 'task', entityId: after.id, before: before || null, after });
    if (!dueAtRejected) cleanModelItemCount++;
  }
  for (const [index, rawItem] of followupsList.entries()) {
    assertRecordObject(rawItem);
    const item = sanitizeFields(rawItem, ['id', 'engagementId', 'kind', 'title', 'expectedDate', 'expectedAt', 'sourceDateText'], salvageWarnings);
    if (item.kind !== 'waiting' && item.kind !== 'question') throw new Error('模型跟进事项类型无效。');
    const itemKind: FollowUpItem['kind'] = item.kind;
    const itemId = optionalStringId(item.id, '跟进事项ID');
    const title = requiredTextField(item.title, '跟进内容');
    const local = base.operations.find(operation => operation.target === 'followup' && operation.after?.kind === itemKind && normalizeTitleKey(operation.after.title) === normalizeTitleKey(title));
    const localFollowup = local?.target === 'followup' ? local.after : undefined;
    const before = itemId ? partition.followUps?.find(followup => followup.id === itemId) : undefined;
    if (itemId && !before && localFollowup?.id !== itemId) throw new Error('模型引用了未知跟进事项。');
    const engagementId = optionalStringId(item.engagementId, '项目ID') || before?.engagementId || localFollowup?.engagementId || (proposedEngagements.length === 1 ? proposedEngagements[0].id : selectedEngagementId);
    const validProjects = [...partition.engagements, ...proposedEngagements, ...base.operations.filter(operation => operation.target === 'engagement' && operation.after).map(operation => operation.after as Engagement)];
    if (engagementId && !validProjects.some(project => project.id === engagementId)) throw new Error('模型跟进事项缺少有效项目关联。');
    if (selectedEngagementId && engagementId && engagementId !== selectedEngagementId) throw new Error('模型试图修改选中项目之外的跟进事项。');
    if (before && (before.kind !== itemKind || before.engagementId !== engagementId)) throw new Error('模型试图改变跟进事项归属。');
    const sourceDateText = optionalTextField(item.sourceDateText, '原日期表达');
    if (item.expectedDate !== undefined && !isValidCalendarDate(item.expectedDate)) throw new Error('模型的预计日期无效。');
    const validExpectedAt = isValidTimestamp(item.expectedAt) ? item.expectedAt : undefined;
    if (item.expectedAt !== undefined && !validExpectedAt) throw new Error('模型预计时间无效。');
    if (item.expectedDate !== undefined && validExpectedAt !== undefined) throw new Error('预计日期与具体时刻不能同时填写。');
    if (itemKind === 'question' && (item.expectedDate !== undefined || validExpectedAt !== undefined)) throw new Error('待确认问题不能由模型补出确定日期。');
    if (validExpectedAt !== undefined && (localFollowup?.expectedDate || !sourceDateText || !base.sourceText.includes(sourceDateText) || !hasClockExpression(sourceDateText))) throw new Error('客户只给日期时，不能补具体时刻作为对方承诺。');
    if (item.expectedDate !== undefined) {
      if (localFollowup?.expectedAt) throw new Error('原文明确了具体时刻，请保留本地时间核对。');
      if (localFollowup?.expectedDate && item.expectedDate !== localFollowup.expectedDate) throw new Error('模型日期与原文日期不一致。');
      if (!localFollowup?.expectedDate) {
        if (!sourceDateText || !base.sourceText.includes(sourceDateText)) throw new Error('模型日期缺少原文依据。');
        const resolved = resolveDeadline(sourceDateText, base.createdAt);
        if (!resolved.dueAt || shanghaiDateKey(Date.parse(resolved.dueAt)) !== item.expectedDate) throw new Error('模型日期与原文日期不一致。');
      }
    }
    if (validExpectedAt !== undefined) {
      const resolved = resolveDeadline(sourceDateText!, base.createdAt);
      if (!resolved.dueAt || resolved.dueAt !== new Date(validExpectedAt).toISOString()) throw new Error('模型时间与原文时间不一致。');
    }
    let followUpDateRejected = false;
    if ((item.expectedDate !== undefined || validExpectedAt !== undefined) && isItemDateUncertain(base.sourceText, title, sourceDateText)) {
      followUpDateRejected = true;
      deferredRejections.push('原文时间尚未确认，模型不能补出确定的客户日期。');
      salvageWarnings.push('部分等待事项日期尚未确认，已忽略不确定客户日期。');
    }
    const after: FollowUpItem = { ...(before || localFollowup || { id: `${base.sourceMessageId}-model-f${index}`, status: 'open', sourceMessageId: base.sourceMessageId, createdAt: base.createdAt }),
      kind: itemKind, title, ...(engagementId ? { engagementId } : {}), updatedAt: base.createdAt };
    if (!followUpDateRejected && typeof item.expectedDate === 'string') { after.expectedDate = item.expectedDate; delete after.expectedAt; }
    if (!followUpDateRejected && validExpectedAt !== undefined) { after.expectedAt = new Date(validExpectedAt).toISOString(); delete after.expectedDate; }
    if (sourceDateText !== undefined) after.sourceDateText = sourceDateText;
    if (operations.some(operation => operation.entityId === after.id)) throw new Error('模型重复修改同一跟进事项。');
    operations.push({ target: 'followup', entityId: after.id, before: before || null, after });
    if (!followUpDateRejected) cleanModelItemCount++;
  }
  const totalModelItems = data.engagements.length + data.tasks.length + followupsList.length;
  if (deferredRejections.length > 0 && (operations.length === 0 || (cleanModelItemCount === 0 && totalModelItems <= 1))) {
    throw new Error(deferredRejections[0]);
  }
  // A provider that has not adopted the optional field cannot erase local responsibility or unresolved facts.
  for (const local of base.operations) {
    if (operations.some(operation => operation.target === local.target && operation.entityId === local.entityId)) continue;
    if (local.target === 'task' && local.after && operations.some(operation => operation.target === 'task' && operation.after?.engagementId === local.after.engagementId && normalizeTitleKey(operation.after.title) === normalizeTitleKey(local.after.title))) continue;
    if (local.target === 'followup' && local.after && operations.some(operation => operation.target === 'followup' && operation.after?.engagementId === local.after.engagementId && operation.after.kind === local.after.kind && normalizeTitleKey(operation.after.title) === normalizeTitleKey(local.after.title))) continue;
    operations.push(cloneJson(local));
  }
  operations.sort((a, b) => Number(a.target !== 'engagement') - Number(b.target !== 'engagement'));
  return { ...base, operations, warnings: [...new Set(['模型结果需要逐项核对，尤其是人物、金额、责任和日期。', ...base.warnings, ...salvageWarnings, ...modelWarnings])] };
}

/** @deprecated Legacy local-only life facade retained for compatibility with older UI test mocks. */
export const AiService = {
  async sendMessage(messages: Message[], _settings: AppSettings, _memories: MemoryItem[], mode: WorkspaceMode): Promise<{reply: string; mutations: StateMutationReceipt[]}> {
    if (mode === 'work') return { reply: '请先核对候选变更，确认后才会写入工作记录。', mutations: [] };
    const last = messages[messages.length - 1];
    const content = last?.content || '';
    const mutations = StateEngine.sniffAndMutate(content, 'life', last?.id);
    if (mutations.length) {
      return { reply: `已更新生活记录：\n${mutations.map(m => m.summaryText).join('\n')}`, mutations };
    }
    const hint = /(?:如果|假如|假设|还没|未到账|别记账|不对|算了)/.test(content)
      ? '这句话包含未发生、假设或撤回表述，仅保留原对话，未记入生活账本或状态。'
      : /(?:同事|朋友|同学|邻居|室友|人家|别人)/.test(content) && !/(?:请|给|帮|替|陪|AA)/.test(content)
        ? '这句话似乎是他人的消费或收入，仅保留原对话，未计入你的生活账本。'
        : '这句话已保留在当前生活对话中，尚未识别出可更新的生活卡片。';
    return { reply: hint, mutations };
  },
};
