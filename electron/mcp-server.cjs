#!/usr/bin/env node
/**
 * Looma Model Context Protocol (MCP) Server
 * 
 * 符合 MCP 2024-11-05 标准规范与 JSON-RPC 2.0 协议
 * 为外部大模型（Claude Desktop, Cursor, 本地智能体等）提供安全、可验证的私有数据底座接口。
 * 遵循 Looma 的授权与审核流程：智能体只读授权数据，写入仅允许提交待人类确权的草稿提案。
 */

const readline = require('node:readline');
const path = require('node:path');
const fs = require('node:fs');
const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');

// 1. 运行时 ABI 自动适配探测
function ensureCompatibleRuntime() {
  if (process.env.ELECTRON_RUN_AS_NODE === '1') return true;
  try {
    require('better-sqlite3');
    return true;
  } catch (err) {
    if (err.code === 'ERR_DLOPEN_FAILED' || err.message.includes('NODE_MODULE_VERSION')) {
      const electronBin = resolveElectronPath();
      if (!electronBin || !fs.existsSync(electronBin)) {
        console.error('[Looma MCP] 错误: better-sqlite3 编译自 Electron，但未找到可用的 Electron 运行时:', electronBin);
        process.exit(1);
      }
      const child = spawn(electronBin, [__filename, ...process.argv.slice(2)], {
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
        stdio: ['inherit', 'inherit', 'inherit']
      });
      child.on('exit', code => process.exit(code || 0));
      return false;
    }
    throw err;
  }
}

function resolveElectronPath() {
  try {
    const pkgElectron = require('electron');
    if (typeof pkgElectron === 'string' && fs.existsSync(pkgElectron)) return pkgElectron;
  } catch (e) {}

  const candidates = [
    path.join(__dirname, '../node_modules/electron/dist/electron.exe'),
    path.join(__dirname, '../../Looma.exe')
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

if (!ensureCompatibleRuntime()) {
  return;
}

const { createPersistence } = require('./persistence.cjs');

// 2. 数据库路径解析
function resolveDatabasePath() {
  const args = process.argv.slice(2);
  const dbIndex = args.indexOf('--db-path');
  if (dbIndex !== -1 && args[dbIndex + 1]) {
    return path.resolve(args[dbIndex + 1]);
  }
  if (process.env.LOOMA_DB_PATH) {
    return path.resolve(process.env.LOOMA_DB_PATH);
  }
  const appData = process.env.APPDATA || (process.platform === 'darwin' ? path.join(process.env.HOME || '', 'Library/Application Support') : path.join(process.env.HOME || '', '.config'));
  const prodDb = path.join(appData, 'Looma', 'looma.sqlite');
  if (fs.existsSync(prodDb)) return prodDb;

  const devDb = path.join(appData, 'personnal-agents', 'looma.sqlite');
  if (fs.existsSync(devDb)) return devDb;

  const localDb = path.resolve(__dirname, '../looma.sqlite');
  if (fs.existsSync(localDb)) return localDb;

  return prodDb;
}

const MCP_SEARCHABLE_KINDS = new Set(['message', 'task', 'engagement', 'followup', 'condition', 'artifact', 'closure', 'todo', 'memory', 'summary']);
const VALID_MEMORY_CATEGORIES = new Set(['preference', 'habit', 'experience', 'person', 'business']);
const VALID_TASK_PRIORITIES = new Set(['high', 'medium', 'low']);

function isValidCalendarDate(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
}

function isValidIsoTimestamp(value) {
  return typeof value === 'string' &&
    /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.test(value) &&
    isValidCalendarDate(value.slice(0, 10)) && Number.isFinite(Date.parse(value));
}

function sanitizeEngagementForMcp(item) {
  if (!item || typeof item !== 'object') return item;
  const { internalContext: _internalContext, ...safe } = item;
  return safe;
}

function sanitizeRecordForMcp(kind, item) {
  if (!item || typeof item !== 'object') return item;
  if (kind === 'engagement') return sanitizeEngagementForMcp(item);
  return item;
}

// 3. MCP 工具与资源元数据定义
const TOOLS_METADATA = [
  {
    name: 'looma_search_records',
    description: '全文搜索 Looma 私有数据底座（支持消息会话、客户项目、待办任务、跟进回访、条件意向、产物草稿、收尾记录、提醒待办、记忆事实与摘要；生活空间需用户授权开启）。',
    inputSchema: {
      type: 'object',
      properties: {
        space: { type: 'string', enum: ['work', 'life'], description: '空间，默认 work（读取 life 需开启 memoryModelEnabled）' },
        kind: {
          type: 'string',
          enum: ['message', 'task', 'engagement', 'followup', 'condition', 'artifact', 'closure', 'todo', 'memory', 'summary'],
          description: '类型：message, task, engagement, followup, condition, artifact, closure, todo, memory, summary'
        },
        query: { type: 'string', description: '搜索词（支持中文分词与模糊匹配）' },
        limit: { type: 'number', description: '结果上限，默认 20，最高 100' }
      },
      required: ['query']
    }
  },
  {
    name: 'looma_get_tasks',
    description: '获取当前业务待办任务列表，支持查看未完成事项或到期待办。',
    inputSchema: {
      type: 'object',
      properties: {
        dueOnly: { type: 'boolean', description: '是否仅筛选今天到期或已逾期的待办' },
        limit: { type: 'number', description: '返回上限，默认 50' }
      }
    }
  },
  {
    name: 'looma_get_engagements',
    description: '获取客户项目推进全景（自动脱敏隐藏 internalContext），包含推进阶段、预算金额、可外发摘要与下一步行动。',
    inputSchema: {
      type: 'object',
      properties: {
        names: { type: 'array', items: { type: 'string' }, description: '客户名称或项目名称列表' },
        limit: { type: 'number', description: '返回上限，默认 50' }
      }
    }
  },
  {
    name: 'looma_get_followups',
    description: '获取客户沟通后的未解决等待跟进事项（waiting: 等待对方确认；question: 自设疑问待求证）。',
    inputSchema: {
      type: 'object',
      properties: {
        dueOnly: { type: 'boolean', description: '是否仅获取已到复核时间的事项' },
        limit: { type: 'number', description: '返回上限，默认 50' }
      }
    }
  },
  {
    name: 'looma_get_memories',
    description: '获取已沉淀并确权的用户事实记忆（包含习惯、偏好、经验、业务事实，自动过滤退役项并保留无状态旧有效记忆）。',
    inputSchema: {
      type: 'object',
      properties: {
        space: { type: 'string', enum: ['work', 'life'], description: '空间，默认 work（读取 life 需开启 memoryModelEnabled）' },
        category: { type: 'string', enum: ['preference', 'habit', 'experience', 'person', 'business'], description: '分类筛选' },
        limit: { type: 'number', description: '返回上限，默认 50' }
      }
    }
  },
  {
    name: 'looma_propose_action',
    description: '【Looma 可验证写入原则】智能体提交新待办/跟进/记忆建议。智能体严禁直接静默写库，此接口将提案按当前最新业务版本安全写入待审草稿区，由人类在 Looma 界面审核确权。',
    inputSchema: {
      type: 'object',
      properties: {
        sourceText: { type: 'string', description: '产生该建议的沟通原文或上下文' },
        proposedTask: {
          type: 'object',
          properties: {
            title: { type: 'string', description: '待办标题' },
            assignee: { type: 'string', description: '负责人' },
            deadline: { type: 'string', description: '截止日期，如 2026-11-15' },
            dueAt: { type: 'string', description: '带时区 ISO8601 截止时间，如 2026-11-15T09:00:00+08:00' },
            priority: { type: 'string', enum: ['high', 'medium', 'low'] },
            engagementId: { type: 'string', description: '关联项目 ID（可选）' }
          },
          required: ['title']
        },
        proposedFollowup: {
          type: 'object',
          properties: {
            kind: { type: 'string', enum: ['waiting', 'question'], description: 'waiting 或 question' },
            title: { type: 'string', description: '跟进/待确认标题' },
            engagementId: { type: 'string', description: '关联项目 ID（可选）' },
            expectedDate: { type: 'string', description: '仅 waiting 可用，YYYY-MM-DD' },
            expectedAt: { type: 'string', description: '仅 waiting 可用，带时区 ISO8601' },
            sourceDateText: { type: 'string', description: '原日期表达' }
          },
          required: ['kind', 'title']
        },
        proposedMemory: {
          type: 'object',
          properties: {
            category: { type: 'string', enum: ['preference', 'habit', 'experience', 'person', 'business'] },
            fact: { type: 'string', description: '事实陈述' },
            importance: { type: 'number', description: '重要程度 1-10' }
          },
          required: ['category', 'fact']
        }
      },
      required: ['sourceText']
    }
  },
  {
    name: 'looma_get_stats',
    description: '获取 Looma 空间统计指标（总记录数、待处理任务数、到期待办数、待跟进事项数、主库体积；life 空间需开启 memoryModelEnabled）。',
    inputSchema: {
      type: 'object',
      properties: {
        space: { type: 'string', enum: ['work', 'life'], description: '空间，默认 work' }
      }
    }
  }
];

const RESOURCES_METADATA = [
  {
    uri: 'looma://work/overview',
    name: '工作看板总览',
    mimeType: 'application/json',
    description: '工作空间聚合状态，包含今日到期、逾期待办及等待跟进概览。'
  },
  {
    uri: 'looma://work/tasks/open',
    name: '未完成待办事项',
    mimeType: 'application/json',
    description: '当前所有的开放待办事项清单。'
  },
  {
    uri: 'looma://work/engagements',
    name: '客户合作推进表',
    mimeType: 'application/json',
    description: '全部在推进中的客户业务线与里程碑。'
  },
  {
    uri: 'looma://work/memories',
    name: '已确权长期记忆',
    mimeType: 'application/json',
    description: '已由用户审核入库的有效工作事实记忆。'
  }
];

// 4. MCP 服务端主体实现
class LoomaMCPServer {
  constructor(dbPath) {
    this.dbPath = dbPath;
    this.persistence = null;
  }

  async init() {
    this.persistence = await createPersistence({ filePath: this.dbPath });
    await this.persistence.request({ op: 'init' });
  }

  async ensureSpaceAuthorized(space) {
    if (space !== 'work' && space !== 'life') throw new Error('空间参数无效（仅支持 work 或 life）');
    if (space === 'life') {
      const settings = await this.persistence.request({ op: 'settings' });
      if (settings?.memoryModelEnabled !== true) {
        return { ok: false, error: '未开启记忆/隐私模型授权（memoryModelEnabled），已拒绝读取生活空间数据。' };
      }
    }
    return { ok: true };
  }

  async collectFiltered(space, kind, predicate, limit, extra = {}) {
    const items = [];
    let cursor;
    const pageLimit = Math.min(200, Math.max(limit * 2, 50));
    for (let pageIndex = 0; pageIndex < 20 && items.length < limit; pageIndex++) {
      const res = await this.persistence.request({
        op: 'list',
        space,
        kind,
        limit: pageLimit,
        ...extra,
        ...(cursor ? { cursor } : {}),
      });
      if (!res || !Array.isArray(res.items)) return { error: res?.error || '查询失败' };
      for (const item of res.items) {
        if (predicate(item)) {
          items.push(item);
          if (items.length >= limit) break;
        }
      }
      cursor = res.nextCursor;
      if (!cursor) break;
    }
    return { items };
  }

  async handleToolCall(name, args = {}) {
    const space = args.space || 'work';
    switch (name) {
      case 'looma_search_records': {
        const auth = await this.ensureSpaceAuthorized(space);
        if (!auth.ok) return { error: auth.error };
        const kind = args.kind || 'message';
        if (!MCP_SEARCHABLE_KINDS.has(kind)) {
          return { error: `不支持搜索类型 ${kind}` };
        }
        if (typeof args.query !== 'string' || !args.query.trim() || args.query.length > 1000) {
          return { error: 'query 必须为 1~1000 字符的非空搜索词' };
        }
        const limit = Math.min(100, Math.max(1, Number.isFinite(Number(args.limit)) ? Math.floor(Number(args.limit)) : 20));
        const res = await this.persistence.request({
          op: 'list',
          space,
          kind,
          query: args.query,
          limit
        });
        if (!res || !res.items) return { error: res?.error || '搜索失败' };
        const items = res.items.map(item => sanitizeRecordForMcp(kind, item));
        return { count: items.length, items };
      }

      case 'looma_get_tasks': {
        const limit = Math.min(100, Math.max(1, Number.isFinite(Number(args.limit)) ? Math.floor(Number(args.limit)) : 50));
        const collected = await this.collectFiltered(
          'work',
          'task',
          t => !t.done,
          limit,
          { dueOnly: Boolean(args.dueOnly) }
        );
        if (collected.error) return { error: collected.error };
        return { totalFound: collected.items.length, tasks: collected.items };
      }

      case 'looma_get_engagements': {
        const limit = Math.min(100, Math.max(1, Number.isFinite(Number(args.limit)) ? Math.floor(Number(args.limit)) : 50));
        const command = { op: 'list', space: 'work', kind: 'engagement', limit };
        if (args.names !== undefined) {
          if (!Array.isArray(args.names) || args.names.some(n => typeof n !== 'string')) {
            return { error: 'names 必须为字符串数组' };
          }
          command.names = args.names;
        }
        const res = await this.persistence.request(command);
        if (!res || !res.items) return { error: res?.error || '获取项目失败' };
        const engagements = res.items.map(sanitizeEngagementForMcp);
        return { count: engagements.length, engagements };
      }

      case 'looma_get_followups': {
        const limit = Math.min(100, Math.max(1, Number.isFinite(Number(args.limit)) ? Math.floor(Number(args.limit)) : 50));
        const dueOnly = Boolean(args.dueOnly);
        const collected = await this.collectFiltered(
          'work',
          'followup',
          f => f.status === 'open',
          limit,
          { dueOnly }
        );
        if (collected.error) return { error: collected.error };
        return { count: collected.items.length, followups: collected.items };
      }

      case 'looma_get_memories': {
        const auth = await this.ensureSpaceAuthorized(space);
        if (!auth.ok) return { error: auth.error };
        const limit = Math.min(100, Math.max(1, Number.isFinite(Number(args.limit)) ? Math.floor(Number(args.limit)) : 50));
        if (args.category !== undefined && !VALID_MEMORY_CATEGORIES.has(args.category)) {
          return { error: '无效的记忆分类' };
        }
        const collected = await this.collectFiltered(
          space,
          'memory',
          m => (!m.status || m.status === 'active') && (!args.category || m.category === args.category),
          limit
        );
        if (collected.error) return { error: collected.error };
        return { count: collected.items.length, memories: collected.items };
      }

      case 'looma_propose_action': {
        if (typeof args.sourceText !== 'string' || !args.sourceText.trim() || args.sourceText.length > 12000) {
          return { error: 'sourceText 必须为 1~12000 字符的非空文本' };
        }
        const existingDraft = await this.persistence.request({
          op: 'get',
          space: 'work',
          kind: 'capture_draft',
          id: 'active-work',
        });
        if (existingDraft && existingDraft.id === 'active-work') {
          return { error: '已有待人类确认的草稿（active-work），请先在 Looma 界面确认或放弃后再提交新提案。' };
        }

        const uid = randomUUID();
        const sessionId = `mcp-proposal-${uid}`;
        const sourceMessageId = `msg-mcp-${uid}`;
        const now = Date.now();
        const operations = [];

        if (args.proposedTask) {
          const t = args.proposedTask;
          if (!t || typeof t !== 'object' || typeof t.title !== 'string' || !t.title.trim() || t.title.length > 500) {
            return { error: 'proposedTask.title 必须为 1~500 字符的非空字符串' };
          }
          const priority = t.priority || 'medium';
          if (!VALID_TASK_PRIORITIES.has(priority)) {
            return { error: 'proposedTask.priority 仅支持 high / medium / low' };
          }
          let engagementId;
          if (t.engagementId !== undefined && t.engagementId !== '') {
            if (typeof t.engagementId !== 'string') return { error: 'proposedTask.engagementId 无效' };
            const found = await this.persistence.request({ op: 'get', space: 'work', kind: 'engagement', id: t.engagementId });
            if (!found) return { error: `关联的客户项目不存在: ${t.engagementId}` };
            engagementId = t.engagementId;
          }
          const deadline = typeof t.deadline === 'string' && t.deadline.trim()
            ? t.deadline.trim()
            : new Date(now).toISOString().slice(0, 10);
          let dueAt;
          if (t.dueAt !== undefined) {
            if (!isValidIsoTimestamp(t.dueAt)) return { error: 'proposedTask.dueAt 必须为带时区的有效 ISO8601 时间戳' };
            dueAt = t.dueAt;
          } else if (isValidCalendarDate(deadline)) {
            dueAt = `${deadline}T09:00:00+08:00`;
          }
          const taskId = `task-${randomUUID()}`;
          operations.push({
            target: 'task',
            entityId: taskId,
            before: null,
            after: {
              id: taskId,
              title: t.title.trim(),
              assignee: typeof t.assignee === 'string' && t.assignee.trim() ? t.assignee.trim() : '我',
              deadline,
              ...(dueAt ? { dueAt } : {}),
              priority,
              done: false,
              ...(engagementId ? { engagementId } : {}),
              sourceDeadlineText: '由外部智能体分析建议'
            }
          });
        }

        if (args.proposedFollowup) {
          const f = args.proposedFollowup;
          if (!f || typeof f !== 'object' || !['waiting', 'question'].includes(f.kind) ||
              typeof f.title !== 'string' || !f.title.trim() || f.title.length > 500) {
            return { error: 'proposedFollowup 格式无效' };
          }
          if (f.expectedDate !== undefined && f.expectedAt !== undefined) {
            return { error: 'proposedFollowup 不能同时包含 expectedDate 和 expectedAt' };
          }
          if (f.kind === 'question' && (f.expectedDate !== undefined || f.expectedAt !== undefined)) {
            return { error: 'question 类型跟进不能设置预期时间' };
          }
          if (f.expectedDate !== undefined && !isValidCalendarDate(f.expectedDate)) {
            return { error: 'proposedFollowup.expectedDate 必须为有效的 YYYY-MM-DD 日期' };
          }
          if (f.expectedAt !== undefined && !isValidIsoTimestamp(f.expectedAt)) {
            return { error: 'proposedFollowup.expectedAt 必须为带时区的有效 ISO8601 时间戳' };
          }
          let engagementId;
          if (f.engagementId !== undefined && f.engagementId !== '') {
            if (typeof f.engagementId !== 'string') return { error: 'proposedFollowup.engagementId 无效' };
            const found = await this.persistence.request({ op: 'get', space: 'work', kind: 'engagement', id: f.engagementId });
            if (!found) return { error: `关联的客户项目不存在: ${f.engagementId}` };
            engagementId = f.engagementId;
          }
          const followupId = `followup-${randomUUID()}`;
          operations.push({
            target: 'followup',
            entityId: followupId,
            before: null,
            after: {
              id: followupId,
              kind: f.kind,
              title: f.title.trim(),
              status: 'open',
              sourceMessageId,
              createdAt: now,
              updatedAt: now,
              ...(engagementId ? { engagementId } : {}),
              ...(f.expectedDate ? { expectedDate: f.expectedDate } : {}),
              ...(f.expectedAt ? { expectedAt: f.expectedAt } : {}),
              ...(typeof f.sourceDateText === 'string' && f.sourceDateText.trim() ? { sourceDateText: f.sourceDateText.trim() } : {})
            }
          });
        }

        if (args.proposedMemory) {
          const m = args.proposedMemory;
          if (!m || typeof m !== 'object' || !VALID_MEMORY_CATEGORIES.has(m.category) ||
              typeof m.fact !== 'string' || !m.fact.trim()) {
            return { error: 'proposedMemory 格式或分类无效' };
          }
          const rawImportance = m.importance === undefined ? 5 : Number(m.importance);
          if (!Number.isFinite(rawImportance) || rawImportance < 0 || rawImportance > 10) {
            return { error: 'proposedMemory.importance 必须为 0~10 的数字' };
          }
          const memoryId = `mem-${randomUUID()}`;
          operations.push({
            target: 'memory',
            entityId: memoryId,
            before: null,
            after: {
              id: memoryId,
              mode: 'work',
              category: m.category,
              fact: m.fact.trim(),
              sourceMessageId,
              createdAt: now,
              importance: rawImportance,
              status: 'active'
            }
          });
        }

        if (!operations.length) {
          return { error: '请至少提供 proposedTask、proposedFollowup 或 proposedMemory 中的一项建议' };
        }

        const initMeta = await this.persistence.request({ op: 'init' });
        let baseRevision = initMeta?.revisions?.work;
        if (!Number.isInteger(baseRevision)) {
          const boot = await this.persistence.request({ op: 'bootstrap', space: 'work' });
          baseRevision = boot?.snapshot?.partitions?.work?.revision ?? 0;
        }

        const draft = {
          id: 'active-work',
          sessionId,
          mode: 'work',
          text: args.sourceText,
          sourceVersion: 0,
          draftVersion: 1,
          sourceMessageId,
          status: 'review',
          updatedAt: now,
          proposal: {
            id: `prop-${sessionId}`,
            sourceMessageId,
            sourceText: args.sourceText,
            mode: 'work',
            baseRevision,
            operations,
            warnings: ['该提案来自外部 MCP 智能体，需经由您当面点击核验以确权落地。'],
            createdAt: now
          }
        };

        const res = await this.persistence.request({
          op: 'saveDraft',
          space: 'work',
          draft
        });

        if (!res.ok) return { error: `保存提案草稿失败: ${res.error}` };
        return {
          status: 'PROPOSAL_STAGED_FOR_HUMAN_REVIEW',
          message: '智能体建议已成功保存至待审草稿区。人类用户将在 Looma 界面看到该提案卡片并执行最终确权。',
          sessionId,
          baseRevision,
          operationsCount: operations.length
        };
      }

      case 'looma_get_stats': {
        const auth = await this.ensureSpaceAuthorized(space);
        if (!auth.ok) return { error: auth.error };
        const stats = await this.persistence.request({ op: 'stats', space });
        return stats;
      }

      default:
        throw new Error(`未知工具: ${name}`);
    }
  }

  async handleResourceRead(uri) {
    switch (uri) {
      case 'looma://work/overview': {
        const [home, stats, conditionsRes, artifactsRes, todosRes, closuresRes] = await Promise.all([
          this.persistence.request({ op: 'workHome', space: 'work' }),
          this.persistence.request({ op: 'stats', space: 'work' }),
          this.persistence.request({ op: 'list', space: 'work', kind: 'condition', limit: 20 }),
          this.persistence.request({ op: 'list', space: 'work', kind: 'artifact', limit: 20 }),
          this.persistence.request({ op: 'list', space: 'work', kind: 'todo', limit: 20 }),
          this.persistence.request({ op: 'list', space: 'work', kind: 'closure', limit: 20 }),
        ]);
        return JSON.stringify({
          home,
          stats,
          v5: {
            conditions: conditionsRes?.items || [],
            artifacts: artifactsRes?.items || [],
            todos: todosRes?.items || [],
            closures: closuresRes?.items || [],
          }
        }, null, 2);
      }
      case 'looma://work/tasks/open': {
        const collected = await this.collectFiltered('work', 'task', t => !t.done, 100);
        return JSON.stringify(collected.items || [], null, 2);
      }
      case 'looma://work/engagements': {
        const res = await this.persistence.request({ op: 'list', space: 'work', kind: 'engagement', limit: 100 });
        return JSON.stringify((res.items || []).map(sanitizeEngagementForMcp), null, 2);
      }
      case 'looma://work/memories': {
        const collected = await this.collectFiltered('work', 'memory', m => !m.status || m.status === 'active', 100);
        return JSON.stringify(collected.items || [], null, 2);
      }
      default:
        throw new Error(`未知资源 URI: ${uri}`);
    }
  }

  close() {
    if (this.persistence) {
      this.persistence.close();
      this.persistence = null;
    }
  }
}

// 5. JSON-RPC 消息分发调度器
async function runStdioServer() {
  const dbPath = resolveDatabasePath();
  const server = new LoomaMCPServer(dbPath);
  try {
    await server.init();
  } catch (err) {
    console.error(`[Looma MCP] 数据库初始化失败 (${dbPath}):`, err);
    process.exit(1);
  }

  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
    terminal: false
  });

  const sendResponse = (id, result, error = null) => {
    const payload = { jsonrpc: '2.0', id };
    if (error) payload.error = error;
    else payload.result = result;
    process.stdout.write(JSON.stringify(payload) + '\n');
  };

  let requestQueue = Promise.resolve();
  let closing = false;
  const cleanup = (exit = false) => {
    if (!closing) {
      closing = true;
      server.close();
    }
    if (exit) process.exit(0);
  };

  rl.on('line', line => {
    requestQueue = requestQueue.then(async () => {
      if (!line.trim()) return;
      let request;
      try {
        request = JSON.parse(line);
      } catch (e) {
        sendResponse(null, null, { code: -32700, message: 'Parse error' });
        return;
      }

      const { id, method, params } = request;

      try {
        switch (method) {
          case 'initialize': {
            sendResponse(id, {
              protocolVersion: '2024-11-05',
              capabilities: {
                tools: {},
                resources: {}
              },
              serverInfo: {
                name: 'looma-mcp-server',
                version: '1.0.0',
                description: 'Looma（灵犀胶囊）可验证隐私数据底座 MCP 服务器'
              }
            });
            break;
          }

          case 'notifications/initialized': {
            // 客户端就绪确认，无需回复
            break;
          }

          case 'ping': {
            sendResponse(id, {});
            break;
          }

          case 'tools/list': {
            sendResponse(id, { tools: TOOLS_METADATA });
            break;
          }

          case 'tools/call': {
            const { name, arguments: args } = params || {};
            const resultData = await server.handleToolCall(name, args || {});
            sendResponse(id, {
              content: [
                {
                  type: 'text',
                  text: JSON.stringify(resultData, null, 2)
                }
              ],
              isError: Boolean(resultData?.error)
            });
            break;
          }

          case 'resources/list': {
            sendResponse(id, { resources: RESOURCES_METADATA });
            break;
          }

          case 'resources/read': {
            const { uri } = params || {};
            const content = await server.handleResourceRead(uri);
            sendResponse(id, {
              contents: [
                {
                  uri,
                  mimeType: 'application/json',
                  text: content
                }
              ]
            });
            break;
          }

          default:
            if (id !== undefined && id !== null) {
              sendResponse(id, null, { code: -32601, message: `Method not found: ${method}` });
            }
        }
      } catch (error) {
        if (id !== undefined && id !== null) {
          sendResponse(id, null, { code: -32603, message: error.message || 'Internal error' });
        }
      }
    }).catch(() => {});
  });

  rl.on('close', () => {
    void requestQueue.finally(() => cleanup(false));
  });
  process.on('SIGINT', () => cleanup(true));
  process.on('SIGTERM', () => cleanup(true));
}

runStdioServer().catch(err => {
  console.error('[Looma MCP FATAL]', err);
  process.exit(1);
});
