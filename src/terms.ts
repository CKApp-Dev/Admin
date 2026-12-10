// School terms and dates, shared by the 行事曆 and 課表 pages. Both publish one
// Firestore document per term, keyed by a term id: 115-1 is 115學年度第1學期.

const TERM_ID = /^(\d{3})-([12])$/;

/** The academic year (115) and semester of a term id, or null. */
export function parseTermId(termId: string): { year: number; semester: 1 | 2 } | null {
  const match = TERM_ID.exec(termId);
  return match ? { year: Number(match[1]), semester: match[2] === '1' ? 1 : 2 } : null;
}

export function isTermId(value: string): boolean {
  return TERM_ID.test(value);
}

export function termLabel(termId: string): string {
  const term = parseTermId(termId);
  return term ? `${term.year}學年度第${term.semester}學期` : termId;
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
  const term = parseTermId(termId);
  if (!term) return termId;
  return term.semester === 1 ? `${term.year}-2` : `${term.year + 1}-1`;
}

/** The term in session on `date`: 第1學期 from August, 第2學期 from February. */
export function currentTermId(date = new Date()): string {
  const year = date.getFullYear();
  const month = date.getMonth() + 1;
  if (month >= 8) return `${year - 1911}-1`;
  if (month === 1) return `${year - 1912}-1`;
  return `${year - 1912}-2`;
}

function isLeap(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

export function daysInMonth(year: number, month: number): number {
  return [31, isLeap(year) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1] ?? 0;
}

/** A real date written YYYY-MM-DD. */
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
