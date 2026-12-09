import test from 'node:test';
import assert from 'node:assert/strict';
import { CalendarPdfError, groupLines, parseCalendarPdf, resolveDates, splitEntries, type TextFragment } from './calendar-pdf.ts';

// Fragments laid out like the school's PDF (coordinates taken from the
// 115學年度第1學期 file): the day grid ends before x≈228, 重要行事 starts at
// 231.6 and 彈性學習 at the 第N節 labels (x=627.2).
const f = (x: number, y: number, text: string): TextFragment => ({ x, y, text });
const page1: TextFragment[] = [
  f(246.1, 1165.9, '臺北市立建國高級中學'), f(389.8, 1165.9, '115'), f(413.8, 1165.9, '學年度暑假暨第'), f(515.5, 1165.9, '1'), f(525.4, 1165.9, '學期行事曆'),
  f(561.6, 1153.3, '★教務處'), f(597.7, 1153.3, '◆學務處'),
  f(93.5, 1107.2, '23'), f(113.2, 1107.2, '24'),
  f(231.6, 1107.2, '8/24 ▲'), f(259.7, 1107.2, '學生代辦費收取審議會議'), f(407.7, 1107.2, '★'), f(415.7, 1107.2, '非學實驗教育審查委員會議'),
  f(231.6, 1086.3, '8/25 ★'), f(259.7, 1086.3, '國文科期初教研會'), f(467.7, 1086.3, '★2026'), f(491.7, 1086.3, '-'), f(495.8, 1086.3, '2027'),
  f(513.8, 1086.3, '美國'), f(531.8, 1086.3, 'AP'), f(541.8, 1086.3, '課程入班鑑定考試'), f(605.8, 1086.3, '('), f(609.8, 1086.3, '物'),
  f(627.2, 1086.3, '第'), f(637.2, 1086.3, '3'), f(643.3, 1086.3, '節'), f(655.7, 1086.3, '高一'), f(676.9, 1086.3, '班會'),
  f(252.1, 1075.9, '理力學、微積分'), f(310.3, 1075.9, 'BC)'),
  f(231.6, 1055.1, '8/26'), f(247.7, 1055.1, '-'), f(251.7, 1055.1, '27 ★115'), f(283.7, 1055.1, '-'), f(287.7, 1055.1, '1'), f(293.7, 1055.1, '資優生縮短修業年限'),
  f(231.6, 1044.7, '9月下旬 ◆五項藝術比賽報名(暫)'),
  f(231.6, 1034.4, '【第1次定期考週】'),
  f(231.6, 1024.0, '10/15-16 ◆第1次定期考(◆考後大掃除)'),
  f(231.6, 1013.6, '2/30 ◆不存在的日期'),
];
const page2: TextFragment[] = [
  f(231.6, 1107.2, '1/18-2/10 ◆寒假'),
  f(627.2, 1070.4, '第'), f(637.2, 1070.4, '4'), f(643.3, 1070.4, '節'),
];

test('fragments on one baseline (within 2 units) form one line, left to right', () => {
  const lines = groupLines([f(300, 100, 'b'), f(200, 101.5, 'a'), f(200, 90, 'c')]);
  assert.deepEqual(lines.map(line => line.cells.map(cell => cell.text).join('')), ['ab', 'c']);
});

test('date prefixes resolve within the term, across the new year and to ten-day spans', () => {
  assert.deepEqual(resolveDates('115-1', '8/24'), ['2026-08-24', '2026-08-24']);
  assert.deepEqual(resolveDates('115-1', '8/26-27'), ['2026-08-26', '2026-08-27']);
  assert.deepEqual(resolveDates('115-1', '12/31-1/8'), ['2026-12-31', '2027-01-08']);
  assert.deepEqual(resolveDates('115-1', '9/2-9月底'), ['2026-09-02', '2026-09-30']);
  assert.deepEqual(resolveDates('115-1', '9月下旬'), ['2026-09-21', '2026-09-30']);
  assert.deepEqual(resolveDates('115-1', '11月中旬-12月上旬'), ['2026-11-11', '2026-12-10']);
  assert.deepEqual(resolveDates('115-2', '2/11'), ['2027-02-11', '2027-02-11']);
  assert.deepEqual(resolveDates('115-2', '2月下旬'), ['2027-02-21', '2027-02-28']);
  assert.equal(resolveDates('115-1', '2/30'), null);
  assert.equal(resolveDates('115-1', '9/12-3'), null);
});

test('one date line splits on markers outside brackets only', () => {
  assert.deepEqual(splitEntries('★國文科期初教研會(09:00)★社會科期初教研會'), ['★國文科期初教研會(09:00)', '★社會科期初教研會']);
  assert.deepEqual(splitEntries('◆第1次定期考(◆考後大掃除)'), ['◆第1次定期考(◆考後大掃除)']);
});

test('the PDF is read into dated events, without staff entries, banners or the 彈性學習 column', () => {
  const result = parseCalendarPdf([page1, page2]);
  assert.equal(result.termId, '115-1');
  assert.deepEqual(result.events, [
    { title: '2026-2027美國AP課程入班鑑定考試(物理力學、微積分BC)', startDate: '2026-08-25', endDate: '2026-08-25', department: '教務處', tentative: false, approximate: false },
    { title: '115-1資優生縮短修業年限', startDate: '2026-08-26', endDate: '2026-08-27', department: '教務處', tentative: false, approximate: false },
    { title: '五項藝術比賽報名(暫)', startDate: '2026-09-21', endDate: '2026-09-30', department: '學務處', tentative: true, approximate: true },
    { title: '第1次定期考(◆考後大掃除)', startDate: '2026-10-15', endDate: '2026-10-16', department: '學務處', tentative: false, approximate: false },
    { title: '寒假', startDate: '2027-01-18', endDate: '2027-02-10', department: '學務處', tentative: false, approximate: false },
  ]);
  assert.deepEqual(result.staffOnly.map(event => event.title), ['學生代辦費收取審議會議', '非學實驗教育審查委員會議', '國文科期初教研會']);
  assert.deepEqual(result.unparsed, ['2/30']);
});

test('a term given by the admin overrides a title without one', () => {
  const untitled = page1.filter(fragment => fragment.y !== 1165.9);
  assert.throws(() => parseCalendarPdf([untitled]), (error: unknown) => error instanceof CalendarPdfError && error.code === 'no-term');
  assert.equal(parseCalendarPdf([untitled], '115-2').events.find(event => event.title === '寒假'), undefined);
  assert.equal(parseCalendarPdf([untitled], '115-2').events[0].startDate, '2027-08-25');
});

test('scanned or unrelated PDFs fail with a reason', () => {
  assert.throws(() => parseCalendarPdf([[]]), (error: unknown) => error instanceof CalendarPdfError && error.code === 'no-text');
  assert.throws(() => parseCalendarPdf([[f(100, 100, '115學年度第1學期'), f(100, 90, '本文沒有日期')]]), (error: unknown) => error instanceof CalendarPdfError && error.code === 'no-columns');
});
