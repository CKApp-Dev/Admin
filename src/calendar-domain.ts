// The school 行事曆, one Firestore document per term at schoolCalendars/{termId}.
// The app shows the published term (at most one; publishing a term returns the
// others to drafts), so a new term needs no app release.

export type CalendarStatus = 'draft' | 'published';

/** One entry, in the shape the app reads (CK APP src/features/todo/school-calendar.ts). */
export interface CalendarEventInput {
  title: string;
  /** Inclusive dates, YYYY-MM-DD. */
  startDate: string;
  endDate: string;
  department: string | null;
  /** 暫: the school has not fixed the date yet. */
  tentative: boolean;
  /** Dated only to 上旬/中旬/下旬 or 月底, so the span is indicative. */
  approximate: boolean;
}

export interface SchoolCalendar {
  id: string;
  term: string;
  status: CalendarStatus;
  events: CalendarEventInput[];
  source: string;
  createdAt: Date | null;
  updatedAt: Date | null;
  createdBy: string;
  updatedBy: string;
}

export const CALENDAR_STATUS_LABELS: Record<CalendarStatus, string> = { draft: '草稿', published: '已發布' };

/** The departments in the PDF's legend, by marker. */
export const DEPARTMENT_MARKERS: Record<string, string> = {
  '★': '教務處', '◆': '學務處', '▲': '總務處', '■': '圖書館', '◎': '輔導室', '●': '人事室',
};
export const DEPARTMENTS = Object.values(DEPARTMENT_MARKERS);

export const MAX_EVENTS = 1000;
export const MAX_TITLE = 200;
export const MAX_DEPARTMENT = 20;
export const MAX_SOURCE = 200;

const TERM_ID = /^(\d{3})-([12])$/;

/** 115-1 is 115學年度第1學期. */
export function isTermId(value: string): boolean {
  return TERM_ID.test(value);
}

export function termLabel(termId: string): string {
  const match = TERM_ID.exec(termId);
  return match ? `${match[1]}學年度第${match[2]}學期` : termId;
}

/** Finds 115學年度…第1學期 in free text (a PDF title, a Data repo file's term). */
export function termIdFromText(text: string): string | null {
  const match = /(\d{3})\s*學年度.{0,12}?第\s*([12一二])\s*學期/.exec(text.replace(/\s+/g, ''));
  if (!match) return null;
  const semester = match[2] === '一' ? '1' : match[2] === '二' ? '2' : match[2];
  return `${match[1]}-${semester}`;
}

/** The term after `termId`: 115-1 → 115-2 → 116-1. */
export function nextTermId(termId: string): string {
  const match = TERM_ID.exec(termId);
  if (!match) return termId;
  return match[2] === '1' ? `${match[1]}-2` : `${Number(match[1]) + 1}-1`;
}

/** The term in session on `date`: 第1學期 from August, 第2學期 from February. */
export function currentTermId(date = new Date()): string {
  const year = date.getFullYear();
  const month = date.getMonth() + 1;
  if (month >= 8) return `${year - 1911}-1`;
  if (month === 1) return `${year - 1912}-1`;
  return `${year - 1912}-2`;
}

/**
 * The calendar year of a month within the term. 第1學期 (with the summer before
 * it) runs July to January, so July onwards falls in the first year; 第2學期
 * runs February to August, all in the second.
 */
export function yearForMonth(termId: string, month: number): number {
  const match = TERM_ID.exec(termId);
  if (!match) throw new Error(`not a term id: ${termId}`);
  const first = Number(match[1]) + 1911;
  return match[2] === '1' && month >= 7 ? first : first + 1;
}

/**
 * The dates a term's calendar plausibly covers, for flagging a wrong year. It
 * is generous: 第1學期's file lists windows that run into March (115-1 has an
 * application period to 3/10), and a typed year is off by a whole year.
 */
export function termRange(termId: string): { start: string; end: string } | null {
  const match = TERM_ID.exec(termId);
  if (!match) return null;
  const first = Number(match[1]) + 1911;
  return match[2] === '1'
    ? { start: `${first}-06-01`, end: `${first + 1}-04-30` }
    : { start: `${first}-12-01`, end: `${first + 1}-09-30` };
}

function isLeap(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

export function daysInMonth(year: number, month: number): number {
  return [31, isLeap(year) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1] ?? 0;
}

export function isDateKey(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const month = Number(match[2]);
  const day = Number(match[3]);
  return month >= 1 && month <= 12 && day >= 1 && day <= daysInMonth(Number(match[1]), month);
}

export function dateKey(year: number, month: number, day: number): string | null {
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) return null;
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

// Staff-facing entries. A student has no use for 學生代辦費收取審議會議.
const STAFF_PATTERNS = [
  '會議', '教研會', '審議', '委員會', '檢討', '查核', '檢修',
  '消毒', '清洗水塔', '研習', '工作小組', '相見歡',
  '期初學務', '期末學務', '安全檢查', '設備檢修',
];
// ...except these, which are aimed at students or families.
const STUDENT_OVERRIDES = ['學校日', '說明會', '座談會', '家長代表大會', '親師', '畢業'];

export function isStaffOnly(title: string): boolean {
  if (STUDENT_OVERRIDES.some(word => title.includes(word))) return false;
  return STAFF_PATTERNS.some(word => title.includes(word));
}

export type EventField = 'title' | 'startDate' | 'endDate' | 'department';
export type EventErrors = Partial<Record<EventField, string>>;

export function validateEvent(event: CalendarEventInput): EventErrors {
  const errors: EventErrors = {};
  const title = event.title.trim();
  if (!title) errors.title = '請輸入活動名稱';
  else if (title.length > MAX_TITLE) errors.title = `活動名稱不可超過 ${MAX_TITLE} 個字元`;
  if (!isDateKey(event.startDate)) errors.startDate = '請選擇開始日期';
  if (!isDateKey(event.endDate)) errors.endDate = '請選擇結束日期';
  else if (isDateKey(event.startDate) && event.endDate < event.startDate) errors.endDate = '結束日期不可早於開始日期';
  if (event.department !== null && event.department.trim().length > MAX_DEPARTMENT) errors.department = '處室名稱過長';
  return errors;
}

/** Errors by row index; empty when every row can be saved. */
export function validateEvents(events: readonly CalendarEventInput[]): Map<number, EventErrors> {
  const errors = new Map<number, EventErrors>();
  events.forEach((event, index) => {
    const rowErrors = validateEvent(event);
    if (Object.keys(rowErrors).length) errors.set(index, rowErrors);
  });
  return errors;
}

/** Rows whose dates fall outside the term, which usually means a wrong year. */
export function outOfTermCount(termId: string, events: readonly CalendarEventInput[]): number {
  const range = termRange(termId);
  if (!range) return 0;
  return events.filter(event => isDateKey(event.startDate) && isDateKey(event.endDate)
    && (event.startDate < range.start || event.endDate > range.end)).length;
}

function compareEvents(a: CalendarEventInput, b: CalendarEventInput): number {
  // Code-point order, the same order tools/convert_calendar_pdf.py sorted in.
  if (a.startDate !== b.startDate) return a.startDate < b.startDate ? -1 : 1;
  if (a.title !== b.title) return a.title < b.title ? -1 : 1;
  return a.endDate < b.endDate ? -1 : a.endDate > b.endDate ? 1 : 0;
}

/** Trimmed, sorted by date, without exact duplicates: what gets saved. */
export function normalizeEvents(events: readonly CalendarEventInput[]): CalendarEventInput[] {
  const seen = new Set<string>();
  return events
    .map(event => ({
      title: event.title.trim(),
      startDate: event.startDate,
      endDate: event.endDate,
      department: event.department?.trim() || null,
      tentative: event.tentative === true,
      approximate: event.approximate === true,
    }))
    .filter(event => {
      const key = JSON.stringify(event);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort(compareEvents);
}

/** A stored or imported entry, or null when it is malformed. */
export function decodeEvent(value: unknown): CalendarEventInput | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (typeof record.title !== 'string' || !isDateKey(record.startDate) || !isDateKey(record.endDate)) return null;
  const event: CalendarEventInput = {
    title: record.title,
    startDate: record.startDate,
    endDate: record.endDate,
    department: typeof record.department === 'string' && record.department.trim() ? record.department : null,
    tentative: record.tentative === true,
    approximate: record.approximate === true,
  };
  return Object.keys(validateEvent(event)).length ? null : event;
}

export interface JsonImport {
  termId: string | null;
  events: CalendarEventInput[];
  skipped: number;
  source: string;
}

/**
 * Reads a calendar JSON file: the Data repo's calendar/<term>.json written by
 * tools/convert_calendar_pdf.py, this site's export, or a bare array of events.
 */
export function parseCalendarJson(text: string): JsonImport {
  let data: unknown;
  try { data = JSON.parse(text); } catch { throw new Error('這不是有效的 JSON 檔案'); }
  const record = data && typeof data === 'object' && !Array.isArray(data) ? data as Record<string, unknown> : null;
  const list = Array.isArray(data) ? data : record && Array.isArray(record.events) ? record.events : null;
  if (!list) throw new Error('找不到活動清單：檔案須包含 events 陣列');
  const events = list.map(decodeEvent).filter((event): event is CalendarEventInput => event !== null);
  if (!events.length) throw new Error('檔案裡沒有可匯入的活動');
  const term = record && typeof record.term === 'string' ? record.term : '';
  const termId = record && typeof record.termId === 'string' && isTermId(record.termId) ? record.termId : termIdFromText(term);
  const source = record && typeof record.source === 'string' ? record.source.slice(0, MAX_SOURCE) : '';
  return { termId, events, skipped: list.length - events.length, source };
}

/** The Data repo's file shape, so an export can be read by older app builds too. */
export function calendarFileJson(termId: string, events: readonly CalendarEventInput[], source: string): string {
  return `${JSON.stringify({ term: termLabel(termId), termId, source, events: normalizeEvents(events) }, null, 2)}\n`;
}
