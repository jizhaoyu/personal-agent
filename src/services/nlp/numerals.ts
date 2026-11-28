const DIGIT_CHARS = '零一二三四五六七八九';
const DIGIT_MAP: Record<string, number> = {
  零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9,
};
const SECTION_UNIT_MAP: Record<string, number> = { 十: 10, 百: 100, 千: 1000 };

const DIGITS_ONLY_RE = /^\d+$/;
const NUMBER_ONLY_RE = /^\d+(?:\.\d+)?$/;
const LEADING_ZERO_CH_RE = /^零+(?=[一二两三四五六七八九])/;
const HUNDRED_CH_RE = /^(?:([一二两三四五六七八九])百)(?:(零)|([一二三四五六七八九])十)?([一二三四五六七八九])?$/;
const HAS_TOKEN_DIGIT_RE = /[\d零一二两三四五六七八九十]/;
const DIGITAL_WAN_RE = /^(\d+(?:\.\d+)?)万(.+)?$/;
const DIGITAL_QIAN_RE = /^(\d+(?:\.\d+)?)千(.+)?$/;
const SINGLE_CH_DIGIT_RE = /^[一二两三四五六七八九]$/;
const SINGLE_ARABIC_DIGIT_RE = /^\d$/;
const TAIL_UNIT_RE = /^(\d+|[一二两三四五六七八九])(千|百)$/;
const WAN_SHORT_RE = /^([零一二两三四五六七八九十百千]+)万([一二两三四五六七八九])$/;
const QIAN_SHORT_RE = /^([一二两三四五六七八九])千([一二两三四五六七八九])$/;

/** Parse Arabic or Chinese integer up to 999; returns -1 for invalid input. */
export function parseChineseInt(raw: string): number {
  const trimmed = raw.trim();
  if (!trimmed) return -1;
  if (DIGITS_ONLY_RE.test(trimmed)) return Number(trimmed);
  const clean = trimmed.replace(LEADING_ZERO_CH_RE, '');
  if (clean in DIGIT_MAP) return DIGIT_MAP[clean];
  const hundredMatch = clean.match(HUNDRED_CH_RE);
  if (hundredMatch) {
    const h = DIGIT_MAP[hundredMatch[1]] * 100;
    const t = hundredMatch[3] ? DIGIT_MAP[hundredMatch[3]] * 10 : 0;
    const o = hundredMatch[4] ? DIGIT_MAP[hundredMatch[4]] : 0;
    return h + t + o;
  }
  if (clean.includes('十')) {
    const parts = clean.split('十');
    if (parts.length !== 2) return -1;
    const [a, b] = parts;
    const tens = a ? (DIGIT_MAP[a] ?? -1) : 1;
    const ones = b ? (DIGIT_MAP[b] ?? -1) : 0;
    return tens >= 0 && ones >= 0 ? tens * 10 + ones : -1;
  }
  return DIGIT_CHARS.indexOf(clean.replace('两', '二'));
}

/** Parse a Chinese numeral section (0-9999) used inside compound monetary tokens. */
export function parseChineseSection(s: string): number {
  let total = 0;
  let current = 0;
  for (const ch of s) {
    if (ch in DIGIT_MAP) current = DIGIT_MAP[ch];
    else if (ch in SECTION_UNIT_MAP) {
      total += (current || 1) * SECTION_UNIT_MAP[ch];
      current = 0;
    }
  }
  return total + current;
}

export function parseUnitMultiplier(unitRaw: string, hasPrefixSymbol: boolean): number | undefined {
  const unit = (unitRaw || '').toLowerCase();
  if (!unit && !hasPrefixSymbol) return undefined;
  if (unit.startsWith('万') || unit.startsWith('w')) return 10000;
  if (unit.startsWith('千') || unit.startsWith('k')) return 1000;
  if (unit === '百') return 100;
  return 1;
}

/** Parse mixed Arabic/Chinese monetary amounts such as 8万5, 三万五, 1.2万, 5k. */
export function parseAmountToken(numRaw: string, unitRaw: string, hasPrefixSymbol: boolean): number | undefined {
  if (!HAS_TOKEN_DIGIT_RE.test(numRaw)) return undefined;
  if (NUMBER_ONLY_RE.test(numRaw)) {
    const multiplier = parseUnitMultiplier(unitRaw, hasPrefixSymbol);
    return multiplier === undefined ? undefined : +numRaw * multiplier;
  }
  const digitalWan = numRaw.match(DIGITAL_WAN_RE);
  if (digitalWan) {
    const highVal = +digitalWan[1] * 10000;
    const tail = digitalWan[2] || '';
    if (!tail) return highVal;
    if (SINGLE_ARABIC_DIGIT_RE.test(tail)) return highVal + +tail * 1000;
    if (SINGLE_CH_DIGIT_RE.test(tail)) return highVal + parseChineseSection(tail) * 1000;
    const tailUnit = tail.match(TAIL_UNIT_RE);
    if (tailUnit) {
      const n = DIGITS_ONLY_RE.test(tailUnit[1]) ? +tailUnit[1] : parseChineseSection(tailUnit[1]);
      return highVal + n * (tailUnit[2] === '千' ? 1000 : 100);
    }
    if (DIGITS_ONLY_RE.test(tail)) return highVal + +tail;
    return highVal + parseChineseSection(tail);
  }
  const digitalQian = numRaw.match(DIGITAL_QIAN_RE);
  if (digitalQian) {
    const highVal = +digitalQian[1] * 1000;
    const tail = digitalQian[2] || '';
    if (!tail) return highVal;
    if (SINGLE_ARABIC_DIGIT_RE.test(tail)) return highVal + +tail * 100;
    if (SINGLE_CH_DIGIT_RE.test(tail)) return highVal + parseChineseSection(tail) * 100;
    if (DIGITS_ONLY_RE.test(tail)) return highVal + +tail;
    return highVal + parseChineseSection(tail);
  }
  const wanShort = numRaw.match(WAN_SHORT_RE);
  if (wanShort) return parseChineseSection(wanShort[1]) * 10000 + parseChineseSection(wanShort[2]) * 1000;
  const qianShort = numRaw.match(QIAN_SHORT_RE);
  if (qianShort) return parseChineseSection(qianShort[1]) * 1000 + parseChineseSection(qianShort[2]) * 100;
  if (numRaw.includes('万')) {
    const [high, low] = numRaw.split('万');
    if (!high) return undefined;
    return parseChineseSection(high) * 10000 + (low ? parseChineseSection(low) : 0);
  }
  if (/[千百]/.test(numRaw)) return parseChineseSection(numRaw);
  const multiplier = parseUnitMultiplier(unitRaw, hasPrefixSymbol);
  if (multiplier === undefined) return undefined;
  return parseChineseSection(numRaw) * multiplier;
}
