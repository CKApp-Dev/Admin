// Reads the school's 行事曆 PDF into events. A port of the 重要行事 half of the
// app repo's tools/convert_calendar_pdf.py; pdf-text.ts supplies the text.
//
// The PDF is a week-per-row table:
//
//     月份 | 週次 | 日 一 二 三 四 五 六 | 重  要  行  事 | 彈 性 學 習 / 團 體 活 動
//
// Text is read with coordinates rather than as flowed text, which inserts
// spaces where a cell wraps mid-word and mixes the columns together. Every
// 重要行事 entry begins a line with its own date prefix (8/24, 8/26-27,
// 12/31-1/8, 9月下旬), so entries are split on lines that start with a date and
// the other lines are wrapped continuations.
//
// Unlike the script, nothing here is fixed to one term's file: the column edges
// are found on the page (the date prefixes open 重要行事, the 第N節 labels open
// 彈性學習) and the year of each month comes from the term in the title.

import { dateKey, daysInMonth, DEPARTMENT_MARKERS, isStaffOnly, termIdFromText, yearForMonth, type CalendarEventInput } from './calendar-domain.ts';

export interface TextFragment {
  x: number;
  y: number;
  text: string;
}

export interface PdfCalendar {
  termId: string;
  /** Entries for students and families. */
  events: CalendarEventInput[];
  /** Staff-only entries (meetings, 研習…), left out unless the admin adds them. */
  staffOnly: CalendarEventInput[];
  /** Date prefixes that could not be turned into dates. */
  unparsed: string[];
}

export class CalendarPdfError extends Error {
  readonly code: 'no-text' | 'no-term' | 'no-columns' | 'no-events';
  constructor(code: CalendarPdfError['code'], message: string) {
    super(message);
    this.code = code;
  }
}

const MARKERS = Object.keys(DEPARTMENT_MARKERS).join('');
const LEADING_MARKERS = new RegExp(`^[${MARKERS}]+`);
const Y_TOLERANCE = 2;

type Line = { y: number; cells: TextFragment[] };

/** Fragments grouped into lines (top to bottom), each sorted left to right. */
export function groupLines(fragments: readonly TextFragment[]): Line[] {
  const buckets = new Map<number, TextFragment[]>();
  for (const fragment of fragments) {
    const bucket = buckets.get(fragment.y);
    if (bucket) bucket.push(fragment); else buckets.set(fragment.y, [fragment]);
  }
  const lines: Line[] = [];
  let current: Line | null = null;
  for (const y of [...buckets.keys()].sort((a, b) => b - a)) {
    if (current && Math.abs(current.y - y) <= Y_TOLERANCE) current.cells.push(...buckets.get(y)!);
    else {
      current = { y, cells: [...buckets.get(y)!] };
      lines.push(current);
    }
  }
  for (const line of lines) line.cells.sort((a, b) => a.x - b.x || (a.text < b.text ? -1 : a.text > b.text ? 1 : 0));
  return lines;
}

const DATE_PREFIX = /^\d{1,2}\/\d{1,2}|^\d{1,2}月(?:上旬|中旬|下旬)/;

/** The most common x among `values` (rounded to a unit), or null. */
function modeOf(values: readonly number[]): number | null {
  const counts = new Map<number, number>();
  for (const value of values) counts.set(Math.round(value), (counts.get(Math.round(value)) ?? 0) + 1);
  let best: number | null = null;
  let bestCount = 0;
  for (const [value, count] of counts) if (count > bestCount) { best = value; bestCount = count; }
  return best === null ? null : Math.min(...values.filter(value => Math.round(value) === best));
}

/** Where the 重要行事 column starts: the x the date prefixes line up on. */
function eventsColumnStart(pages: readonly TextFragment[][]): number | null {
  const start = modeOf(pages.flat().filter(fragment => DATE_PREFIX.test(fragment.text)).map(fragment => fragment.x));
  return start === null ? null : start - 3.5;
}

/** Where 彈性學習 starts: its 第N節 labels, the first text right of 重要行事. */
function flexColumnStart(pages: readonly TextFragment[][], eventsStart: number): number {
  const xs: number[] = [];
  for (const page of pages) {
    for (const { cells } of groupLines(page)) {
      cells.forEach((cell, index) => {
        if (cell.x <= eventsStart + 100 || !cell.text.startsWith('第')) return;
        const label = cells.slice(index, index + 4).map(next => next.text).join('').replace(/\s/g, '');
        if (/^第\d+節/.test(label)) xs.push(cell.x);
      });
    }
  }
  const start = modeOf(xs);
  return start === null ? Infinity : start - 2;
}

const DATE_TOKEN = new RegExp(
  '^('
  + '\\d{1,2}/\\d{1,2}-\\d{1,2}/\\d{1,2}' // 12/31-1/8
  + '|\\d{1,2}/\\d{1,2}-\\d{1,2}月底' // 9/2-9月底
  + '|\\d{1,2}/\\d{1,2}-\\d{1,2}' // 8/26-27
  + '|\\d{1,2}/\\d{1,2}' // 8/24
  + '|\\d{1,2}月(?:上旬|中旬|下旬)-\\d{1,2}月(?:上旬|中旬|下旬)'
  + '|\\d{1,2}月(?:上旬|中旬|下旬)'
  + ')',
);

/** A date prefix as [start, end], or null when it names no real date. */
export function resolveDates(termId: string, token: string): [string, string] | null {
  const day = (month: number, date: number) => dateKey(yearForMonth(termId, month), month, date);
  const monthEnd = (month: number) => day(month, daysInMonth(yearForMonth(termId, month), month));
  const tenDay = (month: number, part: string): [string | null, string | null] =>
    part === '上旬' ? [day(month, 1), day(month, 10)]
      : part === '中旬' ? [day(month, 11), day(month, 20)]
        : [day(month, 21), monthEnd(month)];
  const pair = (start: string | null, end: string | null): [string, string] | null =>
    start && end && start <= end ? [start, end] : null;

  let match = /^(\d{1,2})\/(\d{1,2})-(\d{1,2})\/(\d{1,2})$/.exec(token);
  if (match) return pair(day(+match[1], +match[2]), day(+match[3], +match[4]));
  match = /^(\d{1,2})\/(\d{1,2})-(\d{1,2})月底$/.exec(token);
  if (match) return pair(day(+match[1], +match[2]), monthEnd(+match[3]));
  match = /^(\d{1,2})\/(\d{1,2})-(\d{1,2})$/.exec(token);
  if (match) return pair(day(+match[1], +match[2]), day(+match[1], +match[3]));
  match = /^(\d{1,2})\/(\d{1,2})$/.exec(token);
  if (match) return pair(day(+match[1], +match[2]), day(+match[1], +match[2]));
  match = /^(\d{1,2})月(上旬|中旬|下旬)-(\d{1,2})月(上旬|中旬|下旬)$/.exec(token);
  if (match) return pair(tenDay(+match[1], match[2])[0], tenDay(+match[3], match[4])[1]);
  match = /^(\d{1,2})月(上旬|中旬|下旬)$/.exec(token);
  if (match) return pair(...tenDay(+match[1], match[2]));
  return null;
}

/**
 * One date's run of text into separate entries, split on department markers.
 * Only markers outside brackets start a new entry: in 第1次定期考(◆考後大掃除)
 * the marker qualifies the entry it sits in.
 */
export function splitEntries(body: string): string[] {
  const pieces: string[] = [];
  let current = '';
  let depth = 0;
  for (const char of body.trim()) {
    if (char === '(' || char === '（') depth += 1;
    else if (char === ')' || char === '）') depth = Math.max(0, depth - 1);
    if (MARKERS.includes(char) && depth === 0 && current.trim()) {
      pieces.push(current);
      current = '';
    }
    current += char;
  }
  if (current.trim()) pieces.push(current);
  return pieces.map(piece => piece.trim()).filter(Boolean);
}

function pageEvents(lines: readonly Line[], termId: string, left: number, right: number) {
  const groups: [string, string][] = [];
  let current: [string, string] | null = null;
  for (const { cells } of lines) {
    let text = cells.filter(cell => cell.x >= left && cell.x < right).map(cell => cell.text).join('').trim();
    // 【…】 are week banners (考試週, 補假…) that repeat the dated entries.
    text = text.replace(/【.+?】/g, '').trim();
    if (!text) continue;
    const match = DATE_TOKEN.exec(text);
    if (match) {
      current = [match[1], text.slice(match[0].length)];
      groups.push(current);
    } else if (current) {
      current[1] += text;
    }
  }

  const events: CalendarEventInput[] = [];
  const unparsed: string[] = [];
  for (const [token, body] of groups) {
    const span = resolveDates(termId, token);
    if (!span) { unparsed.push(token); continue; }
    for (const piece of splitEntries(body)) {
      const title = piece.replace(LEADING_MARKERS, '').trim();
      if ([...title].length < 2) continue;
      events.push({
        title,
        startDate: span[0],
        endDate: span[1],
        department: DEPARTMENT_MARKERS[[...piece][0]] ?? null,
        tentative: /[(（]暫[)）]/.test(piece) || piece.endsWith('暫'),
        approximate: token.includes('旬') || token.includes('月底'),
      });
    }
  }
  return { events, unparsed };
}

/**
 * Parses the PDF's text. `termId` overrides the term in the title, for a file
 * whose title does not name one.
 */
export function parseCalendarPdf(pages: readonly TextFragment[][], termId?: string): PdfCalendar {
  if (!pages.some(page => page.length)) {
    throw new CalendarPdfError('no-text', '這份 PDF 沒有可讀取的文字（可能是掃描圖片）。請改用學校提供的原始 PDF，或匯入 JSON。');
  }
  const pageLines = pages.map(groupLines);
  const term = termId ?? termIdFromText(pageLines.flatMap(lines => lines.slice(0, 8)).map(line => line.cells.map(cell => cell.text).join('')).join('\n'));
  if (!term) throw new CalendarPdfError('no-term', '無法從 PDF 標題判斷學年度與學期。');
  const left = eventsColumnStart(pages);
  if (left === null) throw new CalendarPdfError('no-columns', '找不到「重要行事」欄位的日期。這份 PDF 的格式可能與學校行事曆不同。');
  const right = flexColumnStart(pages, left);

  const all: CalendarEventInput[] = [];
  const unparsed: string[] = [];
  for (const lines of pageLines) {
    const page = pageEvents(lines, term, left, right);
    all.push(...page.events);
    unparsed.push(...page.unparsed);
  }
  if (!all.length) throw new CalendarPdfError('no-events', '沒有讀到任何活動。這份 PDF 的格式可能與學校行事曆不同。');
  const order = (a: CalendarEventInput, b: CalendarEventInput) =>
    a.startDate !== b.startDate ? (a.startDate < b.startDate ? -1 : 1) : a.title < b.title ? -1 : a.title > b.title ? 1 : 0;
  all.sort(order);
  return {
    termId: term,
    events: all.filter(event => !isStaffOnly(event.title)),
    staffOnly: all.filter(event => isStaffOnly(event.title)),
    unparsed,
  };
}
