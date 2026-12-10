// Class timetables (課表), one Firestore document per term at
// classSchedules/{termId} holding every class. As with the 行事曆, the app
// shows the published term (at most one), so a new term needs no app release.
//
// Classes are stored in the shape of the Data repo's per-grade files
// (schedules/gaoyi_schedules.json …), which the app already reads:
// schedule.monday … friday, eight periods each, where a slot is a subject or
// { odd, even } for one that alternates 單週 / 雙週.

import { isDateKey, isTermId, termIdFromText, termLabel } from './terms.ts';

export type ScheduleStatus = 'draft' | 'published';
export const SCHEDULE_STATUS_LABELS: Record<ScheduleStatus, string> = { draft: '草稿', published: '已發布' };

export const WEEKDAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday'] as const;
export type Weekday = (typeof WEEKDAYS)[number];
export const WEEKDAY_LABELS: Record<Weekday, string> = {
  monday: '星期一', tuesday: '星期二', wednesday: '星期三', thursday: '星期四', friday: '星期五',
};
export const PERIOD_NAMES = ['一', '二', '三', '四', '五', '六', '七', '八'] as const;
export const PERIOD_COUNT = PERIOD_NAMES.length;

/** A subject, or a slot alternating 單週 (odd) / 雙週 (even). */
export type ScheduleCell = string | { odd: string; even: string };
export type WeekSchedule = Record<Weekday, ScheduleCell[]>;
export interface ClassSchedule { id: string; schedule: WeekSchedule }
/** time is "08:10-09:00". */
export interface BellPeriod { period: number; time: string }

/** What the editor holds for one class: each slot as typed. */
export interface EditorClass { id: string; cells: Record<Weekday, string[]> }

export const MAX_CELL = 40;
export const MAX_CLASSES = 300;
export const MAX_SOURCE = 200;

/** 建中's bell schedule (115學年度第1學期), for a term started by hand. */
export const DEFAULT_PERIODS: BellPeriod[] = [
  '08:10-09:00', '09:10-10:00', '10:10-11:00', '11:10-12:00',
  '13:00-13:50', '14:00-14:50', '15:10-16:00', '16:10-17:00',
].map((time, index) => ({ period: index + 1, time }));

const SCHOOL_NAME = '臺北市立建國高級中學';
const GRADE_LABELS: Record<string, string> = { 1: '高一', 2: '高二', 3: '高三' };

/** 101 is 高一1班; 建中 numbers classes with three digits. */
export function isClassId(value: string): boolean {
  return /^[1-9]\d{2}$/.test(value);
}

export function gradeLabel(classId: string): string {
  return GRADE_LABELS[classId[0]] ?? `${classId[0]}年級`;
}

/** 高一1, as the Data repo files name classes. */
export function className(classId: string): string {
  return `${gradeLabel(classId)}${Number(classId.slice(1))}`;
}

export function byClassId(a: { id: string }, b: { id: string }): number {
  return Number(a.id) - Number(b.id);
}

export function emptyCells(): Record<Weekday, string[]> {
  return Object.fromEntries(WEEKDAYS.map(day => [day, Array<string>(PERIOD_COUNT).fill('')])) as Record<Weekday, string[]>;
}

// ── Slot text ──────────────────────────────────────────────────────────────
// A rotating slot is typed the way the school prints it: 化學(單)/物理(雙).

const HALF = /^(.*?)\s*[(（]\s*(單|雙)\s*週?\s*[)）]$/;

export function parseCellText(text: string): ScheduleCell {
  const trimmed = text.trim();
  const halves = trimmed.split(/\s*(?:[/／]|\r?\n)\s*/);
  if (halves.length === 2) {
    const first = HALF.exec(halves[0]);
    const second = HALF.exec(halves[1]);
    if (first && second && first[2] !== second[2]) {
      const odd = (first[2] === '單' ? first[1] : second[1]).trim();
      const even = (first[2] === '雙' ? first[1] : second[1]).trim();
      // The same subject every week is not a rotation.
      return odd === even ? odd : { odd, even };
    }
  }
  // A wrapped cell from a spreadsheet: the line break is only layout.
  return trimmed.replace(/\s*\r?\n\s*/g, '');
}

export function cellText(cell: ScheduleCell): string {
  return typeof cell === 'string' ? cell : `${cell.odd}(單)/${cell.even}(雙)`;
}

export function isRotating(text: string): boolean {
  return typeof parseCellText(text) !== 'string';
}

// ── Pasting from a spreadsheet ─────────────────────────────────────────────

/** Rows of cells from a spreadsheet copy: tab-separated, with Excel's quoting. */
export function parseTsv(text: string): string[][] {
  const rows: string[][] = [[]];
  let cell = '';
  let quoted = false;
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (quoted) {
      if (char !== '"') cell += char;
      else if (text[index + 1] === '"') { cell += '"'; index++; }
      else quoted = false;
    } else if (char === '"' && cell === '') {
      quoted = true;
    } else if (char === '\t') {
      rows[rows.length - 1].push(cell); cell = '';
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && text[index + 1] === '\n') index++;
      rows[rows.length - 1].push(cell); cell = '';
      rows.push([]);
    } else {
      cell += char;
    }
  }
  rows[rows.length - 1].push(cell);
  // A copied range ends with a line break.
  const last = rows[rows.length - 1];
  if (rows.length > 1 && last.length === 1 && last[0] === '') rows.pop();
  return rows;
}

const DAY_HEADER = /^(?:星期|週|周|禮拜)?[一二三四五六日]$|^(?:mon|tue|wed|thu|fri)/i;
const PERIOD_HEADER = /^(?:第\s*)?[一二三四五六七八1-8]\s*(?:節)?$|^\d{1,2}:\d{2}|^(?:節次|時間|星期|節)$/;

/** Drops a copied 星期 header row and 節次/time label columns. */
export function stripHeaders(grid: string[][]): string[][] {
  const filled = (cells: string[]) => cells.map(cell => cell.trim()).filter(Boolean);
  let rows = grid;
  const head = filled(rows[0] ?? []);
  if (rows.length > 1 && head.length && head.every(cell => DAY_HEADER.test(cell) || PERIOD_HEADER.test(cell))) rows = rows.slice(1);
  // Up to two label columns, e.g. 第一節 then 08:10-09:00.
  for (let pass = 0; pass < 2; pass++) {
    const column = filled(rows.map(row => row[0] ?? ''));
    if (!rows.every(row => row.length > 1) || !column.length || !column.every(cell => PERIOD_HEADER.test(cell))) break;
    rows = rows.map(row => row.slice(1));
  }
  return rows;
}

/**
 * Puts a pasted grid into a class from (period, day): rows run down the
 * periods, columns across the weekdays, like the school's 課程表. Cells past
 * the table's edge are dropped. Returns the new cells and how many were set.
 */
export function pasteGrid(cells: Record<Weekday, string[]>, period: number, dayIndex: number, grid: string[][]): { cells: Record<Weekday, string[]>; count: number } {
  const next = Object.fromEntries(WEEKDAYS.map(day => [day, [...cells[day]]])) as Record<Weekday, string[]>;
  let count = 0;
  grid.forEach((row, rowOffset) => row.forEach((value, columnOffset) => {
    const targetPeriod = period + rowOffset;
    const day = WEEKDAYS[dayIndex + columnOffset];
    if (!day || targetPeriod >= PERIOD_COUNT) return;
    next[day][targetPeriod] = cellText(parseCellText(value));
    count += 1;
  }));
  return { cells: next, count };
}

// ── Stored shape ───────────────────────────────────────────────────────────

export function toEditorClass(entry: ClassSchedule): EditorClass {
  const cells = emptyCells();
  for (const day of WEEKDAYS) {
    entry.schedule[day].forEach((cell, period) => { if (period < PERIOD_COUNT) cells[day][period] = cellText(cell); });
  }
  return { id: entry.id, cells };
}

export function toClassSchedule(entry: EditorClass): ClassSchedule {
  const schedule = Object.fromEntries(WEEKDAYS.map(day => [day, entry.cells[day].map(parseCellText)])) as WeekSchedule;
  return { id: entry.id, schedule };
}

/** 高一 27 班、高二 27 班 */
export function gradeSummary(classes: readonly { id: string }[]): string {
  const counts = new Map<string, number>();
  for (const entry of [...classes].sort(byClassId)) counts.set(gradeLabel(entry.id), (counts.get(gradeLabel(entry.id)) ?? 0) + 1);
  return [...counts].map(([label, count]) => `${label} ${count} 班`).join('、');
}

/**
 * Imported classes replace every class of the grades they cover, so one
 * grade's new file leaves the other grades alone and drops a class that
 * grade no longer has.
 */
export function mergeByGrade<T extends { id: string }>(current: readonly T[], incoming: readonly T[]): { classes: T[]; replaced: T[]; kept: T[] } {
  const grades = new Set(incoming.map(entry => entry.id[0]));
  const replaced = current.filter(entry => grades.has(entry.id[0]));
  const kept = current.filter(entry => !grades.has(entry.id[0]));
  return { classes: [...kept, ...incoming].sort(byClassId), replaced, kept };
}

export function isEmptyClass(entry: EditorClass): boolean {
  return WEEKDAYS.every(day => entry.cells[day].every(cell => !cell.trim()));
}

function decodeCell(value: unknown): ScheduleCell | null {
  if (typeof value === 'string') return value.trim();
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const { odd, even } = value as Record<string, unknown>;
    if (typeof odd === 'string' && typeof even === 'string') {
      return odd.trim() === even.trim() ? odd.trim() : { odd: odd.trim(), even: even.trim() };
    }
  }
  return null;
}

/** A stored or imported class, or null when it is malformed. */
export function decodeClass(value: unknown): ClassSchedule | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const id = typeof record.id === 'number' ? String(record.id) : record.id;
  if (typeof id !== 'string' || !isClassId(id) || !record.schedule || typeof record.schedule !== 'object') return null;
  const raw = record.schedule as Record<string, unknown>;
  const schedule = {} as WeekSchedule;
  for (const day of WEEKDAYS) {
    const list = raw[day] ?? [];
    if (!Array.isArray(list)) return null;
    const cells = list.map(decodeCell);
    if (cells.some(cell => cell === null)) return null;
    // Periods past the eighth must be empty: the app shows eight.
    if (cells.slice(PERIOD_COUNT).some(cell => cellText(cell!) !== '')) return null;
    schedule[day] = [...cells.slice(0, PERIOD_COUNT), ...Array<string>(Math.max(0, PERIOD_COUNT - cells.length)).fill('')] as ScheduleCell[];
  }
  return { id, schedule };
}

/** Minutes past midnight for "08:10", or null. */
function minutes(value: string): number | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!match || Number(match[1]) > 23 || Number(match[2]) > 59) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

export function splitPeriodTime(time: string): { start: string; end: string } {
  const [start = '', end = ''] = time.split('-').map(part => part.trim());
  const pad = (value: string) => (/^\d:\d{2}$/.test(value) ? `0${value}` : value);
  return { start: pad(start), end: pad(end) };
}

/** Eight periods 1–8, each starting after the last one ended; or the first problem. */
export function periodsError(periods: readonly BellPeriod[]): string | null {
  if (periods.length !== PERIOD_COUNT) return `需要 ${PERIOD_COUNT} 節課的時間`;
  let previousEnd = -1;
  for (const [index, period] of periods.entries()) {
    const { start, end } = splitPeriodTime(period.time);
    const from = minutes(start);
    const to = minutes(end);
    if (period.period !== index + 1) return '節次需依序為第一節到第八節';
    if (from === null || to === null) return `請填寫第${PERIOD_NAMES[index]}節的開始與結束時間`;
    if (from >= to) return `第${PERIOD_NAMES[index]}節的結束時間需晚於開始時間`;
    if (from < previousEnd) return `第${PERIOD_NAMES[index]}節與上一節的時間重疊`;
    previousEnd = to;
  }
  return null;
}

/** A stored or imported bell schedule, or null unless it is eight valid periods. */
export function decodePeriods(value: unknown): BellPeriod[] | null {
  if (!Array.isArray(value)) return null;
  const periods = value.flatMap(entry => {
    if (!entry || typeof entry !== 'object') return [];
    const { period, time } = entry as Record<string, unknown>;
    return Number.isInteger(period) && typeof time === 'string' ? [{ period: period as number, time: `${splitPeriodTime(time).start}-${splitPeriodTime(time).end}` }] : [];
  }).sort((a, b) => a.period - b.period);
  return periodsError(periods) === null ? periods : null;
}

export interface ScheduleImport {
  termId: string | null;
  semesterStart: string | null;
  semesterEnd: string | null;
  periods: BellPeriod[] | null;
  classes: ClassSchedule[];
  /** Classes left out because they were malformed. */
  skipped: number;
  /** Classes listed in more than one file; the later file's copy is kept. */
  duplicates: string[];
  /** The files' bell schedules disagree; the first file's is used. */
  periodsDiffer: boolean;
  source: string;
}

/**
 * Reads the Data repo's per-grade files (gaoyi/gaoer/gaosan_schedules.json),
 * any number at once, or this page's export, which has every class in one.
 */
export function parseScheduleFiles(files: readonly { name: string; text: string }[]): ScheduleImport {
  const result: ScheduleImport = { termId: null, semesterStart: null, semesterEnd: null, periods: null, classes: [], skipped: 0, duplicates: [], periodsDiffer: false, source: '' };
  const byId = new Map<string, ClassSchedule>();
  for (const file of files) {
    let data: unknown;
    try { data = JSON.parse(file.text); } catch { throw new Error(`「${file.name}」不是有效的 JSON 檔案`); }
    if (!data || typeof data !== 'object' || Array.isArray(data) || !Array.isArray((data as Record<string, unknown>).classes)) {
      throw new Error(`「${file.name}」找不到班級課表：檔案須包含 classes 陣列`);
    }
    const record = data as Record<string, unknown>;
    if (!result.termId && typeof record.academic_year === 'string') result.termId = termIdFromText(record.academic_year);
    if (!result.termId && typeof record.termId === 'string' && isTermId(record.termId)) result.termId = record.termId;
    if (!result.semesterStart && isDateKey(record.semester_start)) result.semesterStart = record.semester_start;
    if (!result.semesterEnd && isDateKey(record.semester_end)) result.semesterEnd = record.semester_end;
    const periods = decodePeriods(record.periods);
    if (periods && !result.periods) result.periods = periods;
    else if (periods && result.periods && JSON.stringify(periods) !== JSON.stringify(result.periods)) result.periodsDiffer = true;
    for (const entry of record.classes as unknown[]) {
      const decoded = decodeClass(entry);
      if (!decoded) { result.skipped += 1; continue; }
      if (byId.has(decoded.id)) result.duplicates.push(decoded.id);
      byId.set(decoded.id, decoded);
    }
  }
  result.classes = [...byId.values()].sort(byClassId);
  if (!result.classes.length) throw new Error('檔案裡沒有可匯入的班級課表');
  result.source = files.map(file => file.name).join('、').slice(0, MAX_SOURCE);
  return result;
}

/** The Data repo's per-grade shape, holding every class, so the app can read an export too. */
export function scheduleFileJson(termId: string, data: { semesterStart: string; semesterEnd: string; periods: BellPeriod[]; classes: ClassSchedule[] }): string {
  return `${JSON.stringify({
    school: SCHOOL_NAME,
    academic_year: termLabel(termId),
    semester_start: data.semesterStart,
    semester_end: data.semesterEnd,
    periods: data.periods,
    classes: [...data.classes].sort(byClassId).map(entry => ({ id: entry.id, class_name: className(entry.id), schedule: entry.schedule })),
  }, null, 2)}\n`;
}

export interface ScheduleProblems {
  termId?: string;
  semesterStart?: string;
  semesterEnd?: string;
  periods?: string;
  classes?: string;
  /** Problem slots by class: "第三節星期二" and why. */
  cells: Map<string, string>;
}

export function hasProblems(problems: ScheduleProblems): boolean {
  return !!(problems.termId || problems.semesterStart || problems.semesterEnd || problems.periods || problems.classes || problems.cells.size);
}

export function validateSchedule(input: { termId: string; semesterStart: string; semesterEnd: string; periods: BellPeriod[]; classes: EditorClass[] }): ScheduleProblems {
  const problems: ScheduleProblems = { cells: new Map() };
  if (!isTermId(input.termId)) problems.termId = '請輸入學期代碼，例如 115-2（115學年度第2學期）';
  if (!isDateKey(input.semesterStart)) problems.semesterStart = '請選擇開學日';
  if (!isDateKey(input.semesterEnd)) problems.semesterEnd = '請選擇學期結束日';
  else if (isDateKey(input.semesterStart) && input.semesterEnd < input.semesterStart) problems.semesterEnd = '學期結束日不可早於開學日';
  problems.periods = periodsError(input.periods) ?? undefined;
  const ids = new Set<string>();
  if (!input.classes.length) problems.classes = '請至少加入一個班級';
  else if (input.classes.length > MAX_CLASSES) problems.classes = `最多 ${MAX_CLASSES} 個班級`;
  for (const entry of input.classes) {
    if (!isClassId(entry.id)) problems.classes = `班級代碼「${entry.id}」格式不正確，應為三位數，例如 101`;
    else if (ids.has(entry.id)) problems.classes = `班級 ${entry.id} 重複了`;
    ids.add(entry.id);
    for (const [dayIndex, day] of WEEKDAYS.entries()) {
      entry.cells[day].forEach((text, period) => {
        const cell = parseCellText(text);
        const tooLong = typeof cell === 'string' ? cell.length > MAX_CELL : cell.odd.length > MAX_CELL || cell.even.length > MAX_CELL;
        if (tooLong && !problems.cells.has(entry.id)) {
          problems.cells.set(entry.id, `第${PERIOD_NAMES[period]}節${WEEKDAY_LABELS[WEEKDAYS[dayIndex]]}的科目超過 ${MAX_CELL} 個字`);
        }
      });
    }
  }
  return problems;
}
