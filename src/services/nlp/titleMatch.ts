export const WORK_ACTION_PATTERN =
  '完成|提交|交付|发送|补充|提供|回传|准备|确认|回复|跟进|联系|拜访|联调|汇报|演示|对齐|评审|修改|调整|优化|上线|部署|测试|验收|沟通|约见|对接|协调|梳理|核对|核实|汇总|落实|拟定|起草|打款|付款|回款|转账|结款|开票|寄出|寄过来|发过来|盖章|走流程|过会|拍板|定下来|批下来|答复|通知|整理|输出|补齐|补交|回电话|回电|打电话|来电|补|给|发|交|签|出|改|做|写|催|约';

const WORK_ACTION_PREFIX_RE = new RegExp(`^(?:${WORK_ACTION_PATTERN})`);
const TARGET_PUNCT_RE = /[\s\p{P}]/gu;
const TARGET_STRIP_PREFIX_RE = /^(?:交|缴|付)(?=.{2,}$)/;
const TARGET_STRIP_ADMIN_RE = /^找(?:行政|前台)(?=.{2,}$)/;
const SCOPED_STORE_RE = /^([a-z0-9]+店)盘点$/;
const DELIVERY_ROUTE_RE = /^(送.{2,8})去(.{2,8})$/;
const INVENTORY_WORD_RE = /盘点|清点/;

const CORE_PUNCT_RE = /[\s，,。；;！!？?：:“”"‘’'「」『』（）()【】[\]《》<>·]/g;
const CORE_ACTOR_PREFIX_RE =
  /^(?:我方|我们|咱们|我|乙方|客户|对方|甲方|他|她|他们|她们|说|表示|答应|承诺|反馈|把|将|去|先|再|要|需要|必须|得|负责|会|请|帮我|给我)+/;
const CORE_RECIPIENT_PREFIX_RE = /^(?:给|向|找|跟|和)(?:客户|对方|甲方|我们|我方|咱们|我)/;
const CORE_RECIPIENT_SUFFIX_RE = /(?:给|发给|交给|补给|提供给|回传给)(?:客户|对方|甲方|我们|我方|咱们|我)$/;
const CORE_TAIL_NOISE_RE =
  /(?:那件事|这件事|那条待办|这条待办|那条行动|这条行动|那条事项|这条事项|那条|这条|那个|这个|一下|的事|的事情|的时间|的期限|的截止时间|的安排)+$/;
const CORE_OBJECT_TAIL_RE =
  /(?:发过来|发来|寄过来|传过来|回传|补齐|补交|整理好|整理|发过去|发出去了|发出|做好|做完|完成|搞定|处理好|收到了|收到|已收到|已补齐|已解决|了)+$/;

export function normalizeTargetKey(s: string): string {
  return s.normalize('NFKC').toLowerCase().replace(TARGET_PUNCT_RE, '');
}

export function normalizeTitleKey(value: string): string {
  return value.replace(/发送/g, '发').replace(/补充/g, '补').replace(/[\s，,。；;]/g, '');
}

export function hasSplitPair(longer: string, shorter: string): boolean {
  if (shorter.length < 4) return false;
  for (let k = 2; k <= shorter.length - 2; k += 1) {
    if (longer.includes(shorter.slice(0, k)) && longer.includes(shorter.slice(k))) return true;
  }
  return false;
}

export function fuzzyTitleMatch(a: string, b: string): boolean {
  return Boolean(a && b) && (b.includes(a) || a.includes(b) || hasSplitPair(a, b) || hasSplitPair(b, a));
}

export function mentionsTarget(utteranceKey: string, title: string): boolean {
  const key = normalizeTargetKey(title);
  const subject = key.replace(TARGET_STRIP_PREFIX_RE, '').replace(TARGET_STRIP_ADMIN_RE, '');
  if (subject.length >= 2 && utteranceKey.includes(subject)) return true;
  if (hasSplitPair(utteranceKey, key)) return true;
  const scoped = key.match(SCOPED_STORE_RE);
  if (scoped) return utteranceKey.includes(scoped[1]) && INVENTORY_WORD_RE.test(utteranceKey);
  const delivery = key.match(DELIVERY_ROUTE_RE);
  return Boolean(delivery && utteranceKey.includes(delivery[1]) && utteranceKey.includes(delivery[2]));
}

export function normalizeItemCore(text: string): { core: string; object: string } {
  const clean = text
    .normalize('NFKC')
    .toLowerCase()
    .replace(CORE_PUNCT_RE, '')
    .replace(CORE_ACTOR_PREFIX_RE, '')
    .replace(CORE_RECIPIENT_PREFIX_RE, '')
    .replace(CORE_RECIPIENT_SUFFIX_RE, '')
    .replace(CORE_TAIL_NOISE_RE, '');
  const core = clean
    .replace(/^(?:发送|发给|发出|发过去)/, '发')
    .replace(/^(?:补充|补齐|补交|补上|补给)/, '补')
    .replace(/^(?:提交|交付|交给|交上)/, '交')
    .replace(/^(?:提供给|提供)/, '提供')
    .replace(/^(?:修改|调整|优化|改动)/, '改');
  const object = core.replace(WORK_ACTION_PREFIX_RE, '').replace(CORE_OBJECT_TAIL_RE, '');
  return { core, object };
}

export function itemMatchesTitle(existingTitle: string, candidateTitle: string): boolean {
  const a = normalizeItemCore(existingTitle);
  const b = normalizeItemCore(candidateTitle);
  if (!a.core || !b.core) return false;
  if (a.core === b.core) return true;
  if (a.core.length >= 2 && b.core.length >= 2 && (a.core.includes(b.core) || b.core.includes(a.core))) return true;
  if (a.object.length >= 2 && b.object.length >= 2) {
    if (a.object === b.object) return true;
    if (a.object.includes(b.object) || b.object.includes(a.object)) return true;
  }
  if (a.object.length >= 2 && (a.object === b.core || b.core.includes(a.object) || a.object.includes(b.core))) return true;
  return false;
}
