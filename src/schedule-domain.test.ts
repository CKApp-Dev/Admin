import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_PERIODS, cellText, className, decodeClass, decodePeriods, emptyCells, gradeSummary, hasProblems, mergeByGrade, parseCellText, parseScheduleFiles, parseTsv,
  pasteGrid, periodsError, scheduleFileJson, stripHeaders, toClassSchedule, toEditorClass, validateSchedule, type EditorClass,
} from './schedule-domain.ts';

const week = (cell: unknown = '國文') => ({ monday: Array(8).fill(cell), tuesday: Array(8).fill(''), wednesday: Array(8).fill(''), thursday: Array(8).fill(''), friday: Array(8).fill('') });
const gradeFile = (ids: string[], overrides: Record<string, unknown> = {}) => JSON.stringify({
  school: '臺北市立建國高級中學', academic_year: '115學年度第1學期', semester_start: '2026-08-31', semester_end: '2027-01-20',
  periods: DEFAULT_PERIODS, classes: ids.map(id => ({ id, class_name: className(id), schedule: week() })), ...overrides,
});

test('rotating slots read the way the school prints them', () => {
  assert.deepEqual(parseCellText('化學(單)/物理(雙)'), { odd: '化學', even: '物理' });
  assert.deepEqual(parseCellText('物理（雙）／化學（單）'), { odd: '化學', even: '物理' });
  assert.deepEqual(parseCellText(' 歷史 (單週) / 地理 (雙週) '), { odd: '歷史', even: '地理' });
  assert.deepEqual(parseCellText('化學(單)\n物理(雙)'), { odd: '化學', even: '物理' });
  // Not a rotation: both halves the same week, the same subject, or no marks.
  assert.equal(parseCellText('化學(單)/物理(單)'), '化學(單)/物理(單)');
  assert.equal(parseCellText('化學(單)/化學(雙)'), '化學');
  assert.equal(parseCellText('音樂/美術'), '音樂/美術');
  assert.equal(parseCellText('  數學  '), '數學');
  assert.equal(parseCellText('彈性\n學習'), '彈性學習');
  assert.equal(cellText({ odd: '化學', even: '物理' }), '化學(單)/物理(雙)');
  assert.deepEqual(parseCellText(cellText({ odd: '化學', even: '物理' })), { odd: '化學', even: '物理' });
});

test('a spreadsheet copy splits into rows and cells', () => {
  assert.deepEqual(parseTsv('國文\t數學\r\n英文\t\r\n'), [['國文', '數學'], ['英文', '']]);
  assert.deepEqual(parseTsv('"化學(單)\n物理(雙)"\t"說""明"'), [['化學(單)\n物理(雙)', '說"明']]);
  assert.deepEqual(parseTsv('國文'), [['國文']]);
});

test('copied 星期 headers and 節次 columns are dropped', () => {
  const grid = parseTsv('\t星期一\t星期二\n第一節\t08:10-09:00\t國文\t數學\n第二節\t09:10-10:00\t英文\t物理');
  assert.deepEqual(stripHeaders(grid), [['國文', '數學'], ['英文', '物理']]);
  assert.deepEqual(stripHeaders([['國文', '數學']]), [['國文', '數學']]);
  // A single column of subjects is not a label column.
  assert.deepEqual(stripHeaders([['國文'], ['數學']]), [['國文'], ['數學']]);
});

test('pasting fills down the periods and across the weekdays, clipped at the edge', () => {
  const { cells, count } = pasteGrid(emptyCells(), 6, 3, [['化學(單)/物理(雙)', '體育', '多出來'], ['英文', '數學'], ['第九節']]);
  assert.equal(count, 4);
  assert.equal(cells.thursday[6], '化學(單)/物理(雙)');
  assert.equal(cells.friday[6], '體育');
  assert.equal(cells.thursday[7], '英文');
  assert.equal(cells.friday[7], '數學');
  assert.equal(cells.monday[0], '');
});

test('editor cells and stored classes convert both ways', () => {
  const stored = { id: '203', schedule: { ...week('國文'), tuesday: [{ odd: '化學', even: '物理' }, '', '', '', '', '', '', ''] } };
  const editor = toEditorClass(stored);
  assert.equal(editor.cells.tuesday[0], '化學(單)/物理(雙)');
  assert.deepEqual(toClassSchedule(editor), stored);
});

test('classes from files are checked and padded to eight periods', () => {
  assert.equal(decodeClass({ id: 101, schedule: { monday: ['國文'] } })?.schedule.monday.length, 8);
  assert.equal(decodeClass({ id: '101', schedule: { monday: [...Array(8).fill('國文'), ''] } })?.schedule.monday.length, 8);
  assert.equal(decodeClass({ id: '101', schedule: { monday: [...Array(8).fill('國文'), '第九節'] } }), null);
  assert.equal(decodeClass({ id: '1A1', schedule: {} }), null);
  assert.equal(decodeClass({ id: '101', schedule: { monday: [3] } }), null);
  assert.deepEqual(decodeClass({ id: '101', schedule: { monday: [{ odd: '美術', even: '美術' }] } })?.schedule.monday[0], '美術');
});

test('the Data repo grade files import together', () => {
  const result = parseScheduleFiles([
    { name: 'gaoyi_schedules.json', text: gradeFile(['102', '101']) },
    { name: 'gaoer_schedules.json', text: gradeFile(['201', '101', 'bad']) },
  ]);
  assert.equal(result.termId, '115-1');
  assert.equal(result.semesterStart, '2026-08-31');
  assert.equal(result.semesterEnd, '2027-01-20');
  assert.deepEqual(result.periods, DEFAULT_PERIODS);
  assert.deepEqual(result.classes.map(entry => entry.id), ['101', '102', '201']);
  assert.deepEqual(result.duplicates, ['101']);
  assert.equal(result.skipped, 1);
  assert.equal(result.periodsDiffer, false);
  assert.equal(result.source, 'gaoyi_schedules.json、gaoer_schedules.json');
});

test('imports say what they could not use', () => {
  assert.throws(() => parseScheduleFiles([{ name: 'a.json', text: '{' }]), /不是有效的 JSON/);
  assert.throws(() => parseScheduleFiles([{ name: 'a.json', text: '[]' }]), /classes/);
  assert.throws(() => parseScheduleFiles([{ name: 'a.json', text: '{"classes":[]}' }]), /沒有可匯入/);
  const shifted = DEFAULT_PERIODS.map(period => (period.period === 1 ? { period: 1, time: '08:00-08:50' } : period));
  const result = parseScheduleFiles([{ name: 'a.json', text: gradeFile(['101']) }, { name: 'b.json', text: gradeFile(['201'], { periods: shifted, academic_year: 'x' }) }]);
  assert.equal(result.periodsDiffer, true);
  assert.equal(result.termId, '115-1');
});

test('an export reads back the same', () => {
  const classes = parseScheduleFiles([{ name: 'a.json', text: gradeFile(['301', '101']) }]).classes;
  const text = scheduleFileJson('115-2', { semesterStart: '2027-02-11', semesterEnd: '2027-06-30', periods: DEFAULT_PERIODS, classes });
  const data = JSON.parse(text);
  assert.equal(data.academic_year, '115學年度第2學期');
  assert.equal(data.classes[0].class_name, '高一1');
  assert.equal(data.classes[1].class_name, '高三1');
  const back = parseScheduleFiles([{ name: 'export.json', text }]);
  assert.equal(back.termId, '115-2');
  assert.deepEqual(back.classes, [...classes].sort((a, b) => Number(a.id) - Number(b.id)));
});

test('the bell schedule needs eight periods in order', () => {
  assert.equal(periodsError(DEFAULT_PERIODS), null);
  assert.equal(periodsError(DEFAULT_PERIODS.slice(1)), '需要 8 節課的時間');
  assert.match(periodsError(DEFAULT_PERIODS.map((period, index) => (index === 2 ? { ...period, time: '10:10-' } : period))) ?? '', /第三節的開始與結束/);
  assert.match(periodsError(DEFAULT_PERIODS.map((period, index) => (index === 0 ? { ...period, time: '09:00-08:10' } : period))) ?? '', /第一節的結束時間/);
  assert.match(periodsError(DEFAULT_PERIODS.map((period, index) => (index === 1 ? { ...period, time: '08:30-09:20' } : period))) ?? '', /第二節與上一節/);
  assert.equal(periodsError(DEFAULT_PERIODS.map((period, index) => (index === 0 ? { ...period, time: '8:10-9:00' } : period))), null);
});

test('a schedule is checked before saving', () => {
  const entry = (id: string): EditorClass => ({ id, cells: emptyCells() });
  const valid = { termId: '115-2', semesterStart: '2027-02-11', semesterEnd: '2027-06-30', periods: DEFAULT_PERIODS, classes: [entry('101')] };
  assert.equal(hasProblems(validateSchedule(valid)), false);
  assert.ok(validateSchedule({ ...valid, termId: '115' }).termId);
  assert.ok(validateSchedule({ ...valid, semesterEnd: '2027-02-10' }).semesterEnd);
  assert.ok(validateSchedule({ ...valid, classes: [] }).classes);
  assert.match(validateSchedule({ ...valid, classes: [entry('101'), entry('101')] }).classes ?? '', /重複/);
  assert.match(validateSchedule({ ...valid, classes: [entry('1')] }).classes ?? '', /三位數/);
  const long = entry('102');
  long.cells.wednesday[3] = '長'.repeat(41);
  assert.match(validateSchedule({ ...valid, classes: [long] }).cells.get('102') ?? '', /第四節星期三/);
});

test('one grade\'s import replaces only that grade', () => {
  const current = ['101', '102', '201', '202', '203', '301'].map(id => ({ id, from: 'old' }));
  const incoming = ['201', '202'].map(id => ({ id, from: 'new' }));
  const { classes, replaced, kept } = mergeByGrade(current, incoming);
  assert.deepEqual(classes.map(entry => `${entry.id}${entry.from}`), ['101old', '102old', '201new', '202new', '301old']);
  assert.deepEqual(replaced.map(entry => entry.id), ['201', '202', '203']);
  assert.deepEqual(kept.map(entry => entry.id), ['101', '102', '301']);
  assert.equal(gradeSummary(classes), '高一 2 班、高二 2 班、高三 1 班');
});

test('stored bell schedules decode only when complete', () => {
  assert.deepEqual(decodePeriods([...DEFAULT_PERIODS].reverse()), DEFAULT_PERIODS);
  assert.equal(decodePeriods(DEFAULT_PERIODS.slice(2)), null);
  assert.equal(decodePeriods('08:10'), null);
});
