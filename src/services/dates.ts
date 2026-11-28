import { parseChineseInt } from './nlp/numerals';

const SHANGHAI_OFFSET_MS = 8 * 3600000;
const CALENDAR_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const ISO_TIMESTAMP_RE =
  /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;

const EXPLICIT_YMD_RE = /(\d{4})[年\-/](\d{1,2})[月\-/](\d{1,2})[日号]?/;
const DAYS_LATER_RE = /(\d{1,2})\s*天(?:后|之后|内)/;
const EXPLICIT_MONTH_END_RE = /(?:(\d{4})年)?(\d{1,2})月(?:月底|底)/;
const REL_YEAR_MONTH_RE = /(明年|后年)\s*(\d{1,2})月(?:(\d{1,2})[日号]?|(月底|底|月初|初|月中|中))/;
const REL_MONTH_DAY_RE = /((?<![一记写留])下个?|[本这]个?)月(\d{1,2})[日号]?/;
const WEEKDAY_RE = /((?<![一记写留])下个?|[本这]个?)?(周|星期|礼拜)([一二三四五六日天])/;
const NEXT_MONTH_END_RE = /(?<![一记写留])下(?:个)?月(?:月底|底)/;
const CURR_MONTH_END_RE = /(?:这|本)(?:个)?月(?:月底|底)/;
const NEXT_MONTH_START_RE = /(?<![一记写留])下(?:个)?月(?:月初|初)/;
const CURR_MONTH_START_RE = /(?:这|本)(?:个)?月(?:月初|初)/;
const NEXT_MONTH_MID_RE = /(?<![一记写留])下(?:个)?月(?:月中|中)/;
const CURR_MONTH_MID_RE = /(?:这|本)(?:个)?月(?:月中|中)/;
const MONTH_DAY_RE = /(\d{1,2})月(\d{1,2})[日号]?/;
const CLOCK_EXPR_RE =
  /(上午|下午|晚上|傍晚|中午|早上|凌晨|今晚|明早|明晚)?\s*(\d{1,2})(?:[:：](\d{2})|点(?:(半)|(\d{1,2})分?)?)/;

const NORM_MIN_RE = /(点)([零一二两三四五六七八九十]+)(分?)/g;
const NORM_HALF_HOUR_RE = /([零一二两三四五六七八九十]+)\s*个?\s*半\s*小时(?:之)?后/g;
const NORM_PERIOD_HOUR_RE = /(上午|下午|晚上|傍晚|中午|早上|凌晨|今晚|明早|明晚)\s*([零一二两三四五六七八九十]+)点/g;
const NORM_UNIT_NUM_RE =
  /(?<![有早晚快慢差好没多几\d])([零一二两三四五六七八九十]+)\s*个?(?=点(?!(?:儿|头|点|意见|建议|想法|问题|原因|理由|要求|说明|内容|注意|事项|都|也))|分|小时|分钟|天(?:后|之后|内))/g;

/** Date-only business deadlines use Asia/Shanghai and default to 09:00. */
export function shanghaiDateKey(value: number = Date.now()): string {
  return new Date(value + SHANGHAI_OFFSET_MS).toISOString().slice(0, 10);
}

export function shanghaiAddDays(dateKey: string, deltaDays: number): string {
  const utc = Date.parse(`${dateKey}T00:00:00Z`);
  return new Date(utc + deltaDays * 86400000).toISOString().slice(0, 10);
}

export function isValidCalendarDate(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    CALENDAR_DATE_RE.test(value) &&
    Number.isFinite(Date.parse(`${value}T00:00:00Z`)) &&
    new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value
  );
}

export function isValidTimestamp(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    ISO_TIMESTAMP_RE.test(value) &&
    isValidCalendarDate(value.slice(0, 10)) &&
    Number.isFinite(Date.parse(value))
  );
}

export function normalizeTimeText(raw: string, includeRelativeHours = false): string {
  let out = raw
    .replace(/点[一1]刻/g, '点15分')
    .replace(/点[三3]刻/g, '点45分')
    .replace(NORM_MIN_RE, (m, p, n) => {
      const v = parseChineseInt(n);
      return v >= 0 && v <= 59 ? `${p}${v}分` : m;
    });
  if (includeRelativeHours) {
    out = out
      .replace(NORM_HALF_HOUR_RE, (m, n) => {
        const v = parseChineseInt(n);
        return v >= 0 ? `${v * 60 + 30}分钟后` : m;
      })
      .replace(/半\s*个?\s*小时(?:之)?后/g, '30分钟后');
  }
  return out
    .replace(NORM_PERIOD_HOUR_RE, (m, period, n) => {
      const v = parseChineseInt(n);
      return v >= 0 && v <= 99 ? `${period}${v}点` : m;
    })
    .replace(NORM_UNIT_NUM_RE, (m, n) => {
      const v = parseChineseInt(n);
      return v >= 0 && v <= 99 ? String(v) : m;
    });
}

export function resolveDeadline(text: string, now: number = Date.now()): { dueAt?: string; warning?: string } {
  const clean = normalizeTimeText(text.trim());
  const localNow = new Date(now + SHANGHAI_OFFSET_MS);
  let year = localNow.getUTCFullYear();
  let month = localNow.getUTCMonth();
  let day = localNow.getUTCDate();
  let found = false;
  let calendarDate = false;
  const explicit = clean.match(EXPLICIT_YMD_RE);
  const daysLater = clean.match(DAYS_LATER_RE);
  const relYearMonth = clean.match(REL_YEAR_MONTH_RE);
  const explicitMonthEnd = clean.match(EXPLICIT_MONTH_END_RE);
  const relMonthDay = clean.match(REL_MONTH_DAY_RE);
  const weekday = clean.match(WEEKDAY_RE);
  if (explicit) {
    year = +explicit[1]; month = +explicit[2] - 1; day = +explicit[3]; found = true; calendarDate = true;
  } else if (daysLater) {
    day += +daysLater[1]; found = true;
  } else if (/大后天/.test(clean)) { day += 3; found = true; }
  else if (/后天/.test(clean)) { day += 2; found = true; }
  else if (/明天|明早|明晚/.test(clean)) { day += 1; found = true; }
  else if (/今天|今晚|今日/.test(clean)) { found = true; }
  else if (relYearMonth) {
    year += relYearMonth[1] === '明年' ? 1 : 2;
    month = +relYearMonth[2] - 1;
    calendarDate = true;
    const token = relYearMonth[3];
    if (/^\d{1,2}$/.test(token)) {
      day = +token;
    } else if (token.includes('底')) {
      day = month >= 0 && month <= 11 ? new Date(Date.UTC(year, month + 1, 0)).getUTCDate() : 0;
    } else if (token.includes('初')) {
      day = 1;
    } else {
      day = 15;
    }
    found = true;
  } else if (explicitMonthEnd) {
    if (explicitMonthEnd[1]) year = +explicitMonthEnd[1];
    month = +explicitMonthEnd[2] - 1;
    calendarDate = true;
    day = month >= 0 && month <= 11 ? new Date(Date.UTC(year, month + 1, 0)).getUTCDate() : 0;
    found = true;
  } else if (NEXT_MONTH_END_RE.test(clean)) {
    month += 1; day = new Date(Date.UTC(year, month + 1, 0)).getUTCDate(); found = true;
  } else if (CURR_MONTH_END_RE.test(clean)) {
    day = new Date(Date.UTC(year, month + 1, 0)).getUTCDate(); found = true;
  } else if (NEXT_MONTH_START_RE.test(clean)) {
    month += 1; day = 1; found = true;
  } else if (CURR_MONTH_START_RE.test(clean)) {
    day = 1; found = true;
  } else if (NEXT_MONTH_MID_RE.test(clean)) {
    month += 1; day = 15; found = true;
  } else if (CURR_MONTH_MID_RE.test(clean)) {
    day = 15; found = true;
  } else if (relMonthDay) {
    if (relMonthDay[1].startsWith('下')) {
      month += 1;
      if (month > 11) { year += Math.floor(month / 12); month %= 12; }
    }
    day = +relMonthDay[2]; found = true; calendarDate = true;
  } else if (weekday) {
    const target = '一二三四五六日'.indexOf(weekday[3] === '天' ? '日' : weekday[3]);
    const current = (localNow.getUTCDay() + 6) % 7;
    let delta = target - current;
    if (weekday[1]?.startsWith('下')) delta += 7;
    else if (!weekday[1] && delta < 0) delta += 7;
    day += delta; found = true;
  } else if (/月底/.test(clean)) {
    day = new Date(Date.UTC(year, month + 1, 0)).getUTCDate(); found = true;
  } else if (/月初/.test(clean)) {
    day = 1; found = true;
  } else if (/月中/.test(clean)) {
    day = 15; found = true;
  } else {
    const monthDay = clean.match(MONTH_DAY_RE);
    if (monthDay) { month = +monthDay[1] - 1; day = +monthDay[2]; found = true; calendarDate = true; }
    else if (/\d{1,2}号/.test(clean)) return { warning: '日期缺少月份，请确认具体年月日。' };
  }
  if (!found) return { warning: '未识别明确日期，请保留原文并核对。' };
  let hour = 9;
  let minute = 0;
  const clock = clean.match(CLOCK_EXPR_RE);
  if (clock) {
    hour = +clock[2];
    minute = clock[4] === '半' ? 30 : +(clock[3] || clock[5] || 0);
    const clauseParts = clean.slice(0, clock.index ?? 0).split(/[，,；;。\n]/);
    const clausePrefix = clauseParts[clauseParts.length - 1] || '';
    const period = clock[1] || clausePrefix;
    if (/下午|晚上|傍晚|今晚|明晚/.test(period)) {
      if (hour < 12) hour += 12;
      else if (hour === 12 && /晚上|傍晚|今晚|明晚/.test(period)) {
        hour = 0;
        day += 1;
      }
    }
    if (/上午|明早|早上|凌晨/.test(period) && hour === 12) hour = 0;
  }
  if (hour > 23 || minute > 59 || (calendarDate && (month < 0 || month > 11 || day < 1 || day > new Date(Date.UTC(year, month + 1, 0)).getUTCDate()))) {
    return { warning: '日期或时刻无效，请核对。' };
  }
  const date = new Date(Date.UTC(year, month, day, hour - 8, minute));
  return { dueAt: date.toISOString() };
}
