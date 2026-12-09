import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calendarFileJson, currentTermId, isDateKey, isStaffOnly, isTermId, nextTermId, normalizeEvents, outOfTermCount,
  parseCalendarJson, termIdFromText, termLabel, validateEvent, validateEvents, yearForMonth, type CalendarEventInput,
} from './calendar-domain.ts';

const event = (overrides: Partial<CalendarEventInput> = {}): CalendarEventInput => ({
  title: '開學', startDate: '2026-08-31', endDate: '2026-08-31', department: null, tentative: false, approximate: false, ...overrides,
});

test('term ids name an academic year and semester', () => {
  assert.ok(isTermId('115-1'));
  assert.ok(isTermId('115-2'));
  for (const value of ['115-3', '15-1', '1151', '115-1 ', '']) assert.equal(isTermId(value), false, value);
  assert.equal(termLabel('115-1'), '115學年度第1學期');
  assert.equal(nextTermId('115-1'), '115-2');
  assert.equal(nextTermId('115-2'), '116-1');
});

test('the term is read from PDF titles and Data repo files', () => {
  assert.equal(termIdFromText('臺北市立建國高級中學115學年度暑假暨第1學期行事曆115.09.06'), '115-1');
  assert.equal(termIdFromText('115學年度第1學期'), '115-1');
  assert.equal(termIdFromText('114 學年度 第 2 學期 行事曆'), '114-2');
  assert.equal(termIdFromText('114學年度寒假暨第二學期'), '114-2');
  assert.equal(termIdFromText('行事曆'), null);
});

test('month years follow the term: 第1學期 spans two calendar years', () => {
  assert.equal(yearForMonth('115-1', 8), 2026);
  assert.equal(yearForMonth('115-1', 7), 2026);
  assert.equal(yearForMonth('115-1', 12), 2026);
  assert.equal(yearForMonth('115-1', 1), 2027);
  assert.equal(yearForMonth('115-2', 2), 2027);
  assert.equal(yearForMonth('115-2', 8), 2027);
});

test('the suggested term follows the school year', () => {
  assert.equal(currentTermId(new Date(2026, 11, 9)), '115-1');
  assert.equal(currentTermId(new Date(2027, 0, 15)), '115-1');
  assert.equal(currentTermId(new Date(2027, 2, 1)), '115-2');
  assert.equal(currentTermId(new Date(2027, 7, 1)), '116-1');
});

test('dates must exist', () => {
  assert.ok(isDateKey('2026-08-31'));
  assert.ok(isDateKey('2028-02-29'));
  for (const value of ['2027-02-29', '2026-13-01', '2026-04-31', '2026-8-31', '', null]) assert.equal(isDateKey(value), false, String(value));
});

test('rows need a title and an ordered date range', () => {
  assert.deepEqual(validateEvent(event()), {});
  assert.ok(validateEvent(event({ title: '  ' })).title);
  assert.ok(validateEvent(event({ title: 'a'.repeat(201) })).title);
  assert.ok(validateEvent(event({ startDate: '' })).startDate);
  assert.ok(validateEvent(event({ endDate: '2026-08-30' })).endDate);
  assert.ok(validateEvent(event({ department: '處'.repeat(21) })).department);
  assert.deepEqual([...validateEvents([event(), event({ title: '' })]).keys()], [1]);
});

test('saved events are trimmed, sorted by date and free of duplicates', () => {
  const saved = normalizeEvents([
    event({ title: ' 段考 ', startDate: '2026-10-15', endDate: '2026-10-16', department: ' 教務處 ' }),
    event(),
    event({ title: '開學' }),
    event({ title: '開學典禮', department: '' }),
  ]);
  assert.deepEqual(saved.map(row => row.title), ['開學', '開學典禮', '段考']);
  assert.equal(saved[2].department, '教務處');
  assert.equal(saved[1].department, null);
});

test('staff-only entries are recognised, but not those aimed at families', () => {
  assert.ok(isStaffOnly('校務會議(08:30-10:00)'));
  assert.ok(isStaffOnly('國文科期初教研會(09:00)'));
  assert.equal(isStaffOnly('學校日暨親師座談會'), false);
  assert.equal(isStaffOnly('開學典禮(08:10)'), false);
});

test('Data repo files, exports and bare arrays import; malformed rows are counted', () => {
  const file = JSON.stringify({ term: '115學年度第1學期', source: '行事曆.pdf', events: [event(), { title: 'bad', startDate: '2026-02-30', endDate: '2026-02-30' }, event({ title: '段考', department: null })] });
  const parsed = parseCalendarJson(file);
  assert.equal(parsed.termId, '115-1');
  assert.equal(parsed.events.length, 2);
  assert.equal(parsed.skipped, 1);
  assert.equal(parsed.source, '行事曆.pdf');

  const exported = calendarFileJson('115-2', [event({ startDate: '2027-02-11', endDate: '2027-02-11' })], '');
  assert.equal(parseCalendarJson(exported).termId, '115-2');
  assert.equal(JSON.parse(exported).term, '115學年度第2學期');

  const bare = parseCalendarJson(JSON.stringify([event()]));
  assert.equal(bare.termId, null);
  assert.equal(bare.events.length, 1);

  assert.throws(() => parseCalendarJson('{'), /JSON/);
  assert.throws(() => parseCalendarJson('{"events": 1}'), /events/);
  assert.throws(() => parseCalendarJson('{"events": [{"title": ""}]}'), /沒有可匯入/);
});

test('rows outside the term are flagged as a likely wrong year', () => {
  assert.equal(outOfTermCount('115-1', [event(), event({ startDate: '2025-09-01', endDate: '2025-09-01' }), event({ startDate: '2027-01-20', endDate: '2027-01-20' })]), 1);
  // 115-1 lists 2027青少年科學人才培育計畫申請 from 2/1 to 3/10.
  assert.equal(outOfTermCount('115-1', [event({ startDate: '2027-02-01', endDate: '2027-03-10' })]), 0);
  assert.equal(outOfTermCount('115-2', [event({ startDate: '2027-02-11', endDate: '2027-02-11' }), event({ startDate: '2028-02-11', endDate: '2028-02-11' })]), 1);
});
