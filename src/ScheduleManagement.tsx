import { useEffect, useRef, useState, type ClipboardEvent, type KeyboardEvent } from 'react';
import type { User } from 'firebase/auth';
import { addDoc, collection, deleteDoc, doc, onSnapshot, runTransaction, serverTimestamp, Timestamp, type DocumentData } from 'firebase/firestore';
import { db, friendlyError } from './firebase';
import {
  byClassId, className, decodeClass, decodePeriods, DEFAULT_PERIODS, emptyCells, gradeLabel, gradeSummary, hasProblems, isClassId,
  isEmptyClass, mergeByGrade, parseCellText, parseScheduleFiles, parseTsv, pasteGrid, PERIOD_NAMES, SCHEDULE_STATUS_LABELS,
  scheduleFileJson, splitPeriodTime, stripHeaders, toClassSchedule, toEditorClass, validateSchedule, WEEKDAY_LABELS, WEEKDAYS,
  type BellPeriod, type ClassSchedule, type EditorClass, type ScheduleImport, type ScheduleProblems, type ScheduleStatus, type Weekday,
} from './schedule-domain.ts';
import { currentTermId, isDateKey, isTermId, nextTermId, termLabel } from './terms.ts';
import { formatDate } from './domain';
import { Icon } from './ui';

type StoredSchedule = {
  id: string; term: string; status: ScheduleStatus; semesterStart: string; semesterEnd: string;
  periods: BellPeriod[]; classes: ClassSchedule[]; source: string;
  createdAt: Date | null; updatedAt: Date | null; createdBy: string; updatedBy: string;
  /** Malformed classes the editor cannot show; saving drops them. */
  dropped: number;
};
type Times = { start: string; end: string }[];
type SaveMode = 'draft' | 'publish' | 'update';

const COLLECTION = 'classSchedules';

function dateValue(value: unknown): Date | null { return value instanceof Timestamp ? value.toDate() : null; }
const toTimes = (periods: readonly BellPeriod[]): Times => periods.map(period => splitPeriodTime(period.time));
const fromTimes = (times: Times): BellPeriod[] => times.map((time, index) => ({ period: index + 1, time: `${time.start}-${time.end}` }));

function decodeSchedule(id: string, data: DocumentData): StoredSchedule | null {
  if (!isTermId(id) || typeof data.term !== 'string' || !Object.hasOwn(SCHEDULE_STATUS_LABELS, data.status)
    || !isDateKey(data.semesterStart) || !isDateKey(data.semesterEnd) || !Array.isArray(data.classes)
    || typeof data.createdBy !== 'string' || typeof data.updatedBy !== 'string') return null;
  const periods = decodePeriods(data.periods);
  if (!periods) return null;
  const classes = data.classes.map(decodeClass).filter((entry): entry is ClassSchedule => entry !== null).sort(byClassId);
  return {
    id, term: data.term, status: data.status as ScheduleStatus, semesterStart: data.semesterStart, semesterEnd: data.semesterEnd,
    periods, classes, source: typeof data.source === 'string' ? data.source : '',
    createdAt: dateValue(data.createdAt), updatedAt: dateValue(data.updatedAt), createdBy: data.createdBy, updatedBy: data.updatedBy,
    dropped: data.classes.length - classes.length,
  };
}

/** Our own messages are already in Chinese; the browser speaks English. */
function importError(error: unknown): string {
  const message = error instanceof Error ? error.message : '';
  return /[一-鿿]/.test(message) ? message : '無法讀取這個 JSON 檔案，請確認檔案後重試。';
}

function gradesOf(classes: readonly { id: string }[]): string {
  return [...new Set([...classes].sort(byClassId).map(entry => gradeLabel(entry.id)))].join('、');
}

export default function ScheduleManagement({ user, onOpenAnnouncements }: { user: User; onOpenAnnouncements: () => void }) {
  const [schedules, setSchedules] = useState<StoredSchedule[]>([]);
  const [loading, setLoading] = useState(true);
  const [listError, setListError] = useState('');
  const [retry, setRetry] = useState(0);
  const [editorOpen, setEditorOpen] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [termId, setTermId] = useState('');
  const [semesterStart, setSemesterStart] = useState('');
  const [semesterEnd, setSemesterEnd] = useState('');
  const [times, setTimes] = useState<Times>(() => toTimes(DEFAULT_PERIODS));
  const [classes, setClasses] = useState<EditorClass[]>([]);
  const [activeClass, setActiveClass] = useState<string | null>(null);
  const [source, setSource] = useState('');
  const [baseline, setBaseline] = useState<number | null>(null);
  const [dirty, setDirty] = useState(false);
  const [problems, setProblems] = useState<ScheduleProblems | null>(null);
  const [bellOpen, setBellOpen] = useState(false);
  const [importNotes, setImportNotes] = useState<string[]>([]);
  const [gridNote, setGridNote] = useState('');
  const [actionError, setActionError] = useState('');
  const [success, setSuccess] = useState('');
  const [published, setPublished] = useState<string | null>(null);
  const [draftCreated, setDraftCreated] = useState(false);
  const [saving, setSaving] = useState(false);
  const [importing, setImporting] = useState(false);
  const jsonInput = useRef<HTMLInputElement>(null);
  // updatedAt of the version a save just replaced: the transaction resolves
  // before the listener delivers the new version, so that one is stale.
  const replacedVersion = useRef<number | null | undefined>(undefined);
  // The open term as the list last showed it, and one this editor is deleting,
  // to tell a deletion elsewhere from a term not yet in the list or our own.
  const seenId = useRef<string | null>(null);
  const deletingId = useRef<string | null>(null);

  const selected = schedules.find(row => row.id === selectedId);
  const live = schedules.filter(row => row.status === 'published');
  const activeTerm = selectedId ?? termId.trim();
  const busy = saving || importing || loading || !!listError;
  const current = classes.find(entry => entry.id === activeClass) ?? null;
  const grades = [...new Set(classes.map(entry => entry.id[0]))];
  const activeGrade = current?.id[0] ?? grades[0];
  const gradeClasses = classes.filter(entry => entry.id[0] === activeGrade);
  const problemFor = (id: string) => problems?.cells.get(id);

  useEffect(() => {
    setLoading(true); setListError('');
    return onSnapshot(collection(db!, COLLECTION), snapshot => {
      const records = snapshot.docs.map(item => decodeSchedule(item.id, item.data({ serverTimestamps: 'estimate' })))
        .filter((item): item is StoredSchedule => item !== null)
        .sort((a, b) => (a.id < b.id ? 1 : -1));
      setSchedules(records); setLoading(false);
      setListError(records.length !== snapshot.docs.length ? '部分學期資料格式不正確，請由專案管理者檢查資料。' : '');
    }, error => { setSchedules([]); setLoading(false); setListError(friendlyError(error)); });
  }, [retry]);

  function fill(schedule: StoredSchedule) {
    setTermId(schedule.id); setSemesterStart(schedule.semesterStart); setSemesterEnd(schedule.semesterEnd);
    setTimes(toTimes(schedule.periods)); setClasses(schedule.classes.map(toEditorClass)); setSource(schedule.source);
    setActiveClass(previous => (previous && schedule.classes.some(entry => entry.id === previous) ? previous : schedule.classes[0]?.id ?? null));
  }

  // Another admin's save shows up here unless this editor holds unsaved changes.
  useEffect(() => {
    if (dirty || !selected) return;
    const version = selected.updatedAt?.getTime() ?? null;
    if (replacedVersion.current !== undefined) {
      if (version === replacedVersion.current) return;
      replacedVersion.current = undefined;
    }
    fill(selected); setBaseline(version);
  }, [dirty, selected]);

  // A term deleted elsewhere stays open as a new, unsaved one.
  useEffect(() => {
    if (selected) { seenId.current = selected.id; return; }
    if (!selectedId || seenId.current !== selectedId || deletingId.current === selectedId) return;
    seenId.current = null;
    setSelectedId(null); setTermId(selectedId); setBaseline(null); setDirty(true);
    setActionError('其他管理員已刪除這個學期。畫面上的內容尚未儲存；儲存後會重新建立。');
  }, [selectedId, selected]);

  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  function clearMessages() { setActionError(''); setSuccess(''); setPublished(null); setDraftCreated(false); setGridNote(''); }

  function changed() { setDirty(true); setSuccess(''); setPublished(null); setDraftCreated(false); }

  function clearProblem(key: Exclude<keyof ScheduleProblems, 'cells'>) {
    setProblems(previous => (previous?.[key] ? { ...previous, [key]: undefined } : previous));
  }

  function confirmDiscard(): boolean {
    return !dirty || window.confirm('目前有尚未儲存的變更。要捨棄變更嗎？');
  }

  /** The newest term's bell schedule: a new term most likely keeps it. */
  function latestPeriods(): BellPeriod[] { return schedules[0]?.periods ?? DEFAULT_PERIODS; }

  function suggestedTerm(): string {
    const latest = schedules[0]?.id;
    return latest ? nextTermId(latest) : currentTermId();
  }

  function open(schedule: StoredSchedule | null, newTermId = '') {
    if (saving || !confirmDiscard()) return;
    setEditorOpen(true); setSelectedId(schedule?.id ?? null);
    if (schedule) fill(schedule);
    else {
      setTermId(newTermId); setSemesterStart(''); setSemesterEnd(''); setTimes(toTimes(latestPeriods()));
      setClasses([]); setActiveClass(null); setSource('');
    }
    setBaseline(schedule?.updatedAt?.getTime() ?? null); setDirty(false);
    setProblems(null); setBellOpen(false); setImportNotes([]); clearMessages();
  }

  /** Puts imported classes in the editor for review; nothing is saved yet. */
  function loadImport(id: string, parsed: ScheduleImport) {
    const existing = schedules.find(row => row.id === id);
    const sameTerm = editorOpen && activeTerm === id;
    if (!sameTerm && !confirmDiscard()) return;
    const base = sameTerm ? classes : existing ? existing.classes.map(toEditorClass) : [];
    const { classes: merged, replaced, kept } = mergeByGrade(base, parsed.classes.map(toEditorClass));
    if (replaced.length && !window.confirm(`要以匯入的 ${parsed.classes.length} 個班級，取代${termLabel(id)}目前${gradesOf(replaced)}的 ${replaced.length} 個班級嗎？${kept.length ? `\n${gradesOf(kept)}的課表保持不變。` : ''}\n儲存之前，App 不會有任何變更。`)) return;
    if (!sameTerm) {
      setSelectedId(existing ? id : null);
      setBaseline(existing?.updatedAt?.getTime() ?? null);
    }
    const fallback = sameTerm ? null : existing;
    setEditorOpen(true); setTermId(id);
    setSemesterStart(parsed.semesterStart ?? (fallback ? fallback.semesterStart : sameTerm ? semesterStart : ''));
    setSemesterEnd(parsed.semesterEnd ?? (fallback ? fallback.semesterEnd : sameTerm ? semesterEnd : ''));
    if (parsed.periods) setTimes(toTimes(parsed.periods));
    else if (!sameTerm) setTimes(toTimes(existing?.periods ?? latestPeriods()));
    setClasses(merged); setActiveClass(parsed.classes[0].id); setSource(parsed.source); setDirty(true);
    setProblems(null); setBellOpen(false); clearMessages();
    const notes: string[] = [];
    if (parsed.skipped) notes.push(`有 ${parsed.skipped} 個班級的資料格式不正確，已略過。`);
    if (parsed.duplicates.length) notes.push(`班級 ${parsed.duplicates.join('、')} 出現在多個檔案中，採用較後面檔案的內容。`);
    if (parsed.periodsDiffer) notes.push('檔案之間的上課時間不一致，已採用第一個檔案的上課時間，請確認「上課時間」。');
    if (!parsed.semesterStart) notes.push('檔案沒有開學日，請在下方填寫，App 依開學日判斷單雙週。');
    setImportNotes(notes);
    setSuccess(`已讀取 ${termLabel(id)}的課表：${gradeSummary(parsed.classes)}。請檢查內容，再儲存草稿或發布。`);
  }

  async function importJson(files: File[]) {
    setImporting(true); clearMessages();
    try {
      const parsed = parseScheduleFiles(await Promise.all(files.map(async file => ({ name: file.name, text: await file.text() }))));
      let id = parsed.termId ?? (editorOpen && isTermId(activeTerm) ? activeTerm : null);
      if (!id) {
        const answer = window.prompt('檔案沒有標示學期。請輸入學期代碼（例如 115-2）：', suggestedTerm());
        if (answer === null) return;
        if (!isTermId(answer.trim())) throw new Error('學期代碼的格式是「學年度-學期」，例如 115-2。');
        id = answer.trim();
      }
      loadImport(id, parsed);
    } catch (error) {
      setActionError(importError(error));
    } finally { setImporting(false); }
  }

  function exportJson() {
    if (!isTermId(activeTerm)) return;
    const text = scheduleFileJson(activeTerm, { semesterStart, semesterEnd, periods: fromTimes(times), classes: classes.map(toClassSchedule) });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
    link.download = `${activeTerm}-schedules.json`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }

  function setCells(id: string, cells: Record<Weekday, string[]>) {
    setClasses(previous => previous.map(entry => (entry.id === id ? { ...entry, cells } : entry)));
    setProblems(previous => {
      if (!previous?.cells.has(id)) return previous;
      const next = new Map(previous.cells); next.delete(id);
      return { ...previous, cells: next };
    });
    changed();
  }

  function editCell(period: number, day: Weekday, value: string) {
    if (!current) return;
    const cells = { ...current.cells, [day]: current.cells[day].map((text, index) => (index === period ? value : text)) };
    setCells(current.id, cells); setGridNote('');
  }

  /** A range copied from Excel or Google Sheets fills the table from this slot. */
  function pasteInto(event: ClipboardEvent<HTMLInputElement>, period: number, dayIndex: number) {
    const text = event.clipboardData.getData('text/plain');
    if (!current || !/[\t\r\n]/.test(text)) return;
    event.preventDefault();
    const grid = stripHeaders(parseTsv(text));
    const { cells, count } = pasteGrid(current.cells, period, dayIndex, grid);
    const outside = grid.reduce((sum, row) => sum + row.length, 0) - count;
    setCells(current.id, cells);
    setGridNote(`已貼上 ${count} 格${outside ? `；超出課表範圍的 ${outside} 格沒有貼上` : ''}。`);
  }

  function moveFocus(event: KeyboardEvent<HTMLInputElement>, period: number, dayIndex: number) {
    const step = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' || (event.key === 'Enter' && !event.nativeEvent.isComposing) ? 1 : 0;
    if (!step) return;
    const target = document.getElementById(`cell-${period + step}-${dayIndex}`);
    if (!target) return;
    event.preventDefault();
    (target as HTMLInputElement).focus();
  }

  function addClass() {
    const ids = gradeClasses.map(entry => Number(entry.id));
    const next = ids.length ? String(Math.max(...ids) + 1) : activeGrade ? `${activeGrade}01` : '101';
    const answer = window.prompt('請輸入班級代碼（三位數，例如 101 代表高一1班）：', isClassId(next) ? next : '');
    if (answer === null) return;
    const id = answer.trim();
    if (!isClassId(id)) { setActionError('班級代碼應為三位數，例如 101 代表高一1班。'); return; }
    setActionError('');
    if (classes.some(entry => entry.id === id)) { setActiveClass(id); setGridNote(`班級 ${id} 已經在課表中。`); return; }
    setClasses(previous => [...previous, { id, cells: emptyCells() }].sort(byClassId));
    setActiveClass(id); clearProblem('classes'); changed();
    requestAnimationFrame(() => document.getElementById('cell-0-0')?.focus());
  }

  function removeClass() {
    if (!current || !window.confirm(`要從這個學期移除${className(current.id)}（${current.id}）的課表嗎？\n儲存之前，App 不會有任何變更。`)) return;
    const index = classes.findIndex(entry => entry.id === current.id);
    const rest = classes.filter(entry => entry.id !== current.id);
    setClasses(rest); setActiveClass(rest[Math.min(index, rest.length - 1)]?.id ?? null);
    setProblems(previous => {
      if (!previous?.cells.has(current.id)) return previous;
      const cells = new Map(previous.cells); cells.delete(current.id);
      return { ...previous, cells };
    });
    clearProblem('classes'); changed();
  }

  function editTime(period: number, edge: 'start' | 'end', value: string) {
    setTimes(previous => previous.map((time, index) => (index === period ? { ...time, [edge]: value } : time)));
    clearProblem('periods'); changed();
  }

  async function save(mode: SaveMode) {
    if (busy) return;
    clearMessages();
    const id = activeTerm;
    const periods = fromTimes(times);
    const found = validateSchedule({ termId: id, semesterStart, semesterEnd, periods, classes });
    if (hasProblems(found)) {
      setProblems(found);
      if (found.periods) setBellOpen(true);
      const fieldProblem = found.termId || found.semesterStart || found.semesterEnd || found.periods;
      const [firstClass] = found.cells.keys();
      if (!fieldProblem && firstClass) setActiveClass(firstClass);
      setActionError(found.classes ?? (fieldProblem ? '有欄位需要修正，請檢查標示紅框的地方。'
        : `班級 ${[...found.cells.keys()].join('、')} 的課表需要修正：${found.cells.get(firstClass)}。`));
      const focusId = found.termId ? 'schedule-term' : found.semesterStart ? 'schedule-start' : found.semesterEnd ? 'schedule-end' : found.periods ? 'period-start-0' : null;
      if (focusId) requestAnimationFrame(() => document.getElementById(focusId)?.focus());
      return;
    }
    const stored = classes.map(toClassSchedule);
    const empty = classes.filter(isEmptyClass).length;
    const replaced = mode === 'publish' ? live.filter(row => row.id !== id) : [];
    if (mode === 'publish' && !window.confirm(`發布後，App 會改用${termLabel(id)}的課表（${gradeSummary(stored)}）與上課時間${replaced.length ? `，取代目前的${replaced.map(row => row.term).join('、')}` : ''}。${empty ? `\n其中 ${empty} 個班級沒有任何課程。` : ''}\n\n還沒有課表的同學會直接看到新課表；已經有課表的同學，要在 App「課表」的選單按「重新匯入課表」才會換成新的。\n\n確定發布嗎？`)) return;
    if (mode === 'update' && !window.confirm('這個學期正在 App 中顯示，儲存後會立即更新 App 的課表與上課時間。確定儲存嗎？')) return;

    setSaving(true);
    try {
      await runTransaction(db!, async transaction => {
        const ref = doc(db!, COLLECTION, id);
        const existing = await transaction.get(ref);
        const others = await Promise.all(replaced.map(row => transaction.get(doc(db!, COLLECTION, row.id))));
        const data = {
          term: termLabel(id), status: mode === 'draft' ? 'draft' : 'published', semesterStart, semesterEnd, periods, classes: stored, source,
          updatedAt: serverTimestamp(), updatedBy: user.uid,
        };
        if (selectedId) {
          if (!existing.exists()) throw new Error('schedule-deleted');
          if ((dateValue(existing.data().updatedAt)?.getTime() ?? null) !== baseline) throw new Error('schedule-changed');
          transaction.update(ref, data);
        } else {
          if (existing.exists()) throw new Error('schedule-exists');
          transaction.set(ref, { ...data, createdAt: serverTimestamp(), createdBy: user.uid });
        }
        for (const other of others) {
          if (other.exists() && other.data().status === 'published') transaction.update(other.ref, { status: 'draft', updatedAt: serverTimestamp(), updatedBy: user.uid });
        }
      });
      replacedVersion.current = selectedId ? baseline : undefined;
      setSelectedId(id); setClasses(stored.map(toEditorClass)); setDirty(false); setProblems(null); setImportNotes([]);
      if (mode === 'draft') setSuccess('草稿已儲存。App 不會顯示草稿；確認內容後再發布。');
      else {
        setSuccess(mode === 'publish'
          ? `已發布${termLabel(id)}的課表。App 下次更新資料時（開啟 App 或約一小時內）就會改用新的課表與上課時間。`
          : 'App 的課表已更新。');
        setPublished(termLabel(id));
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : '';
      setActionError(message === 'schedule-changed' ? '其他管理員已更新這個學期。請重新選取學期，確認最新內容後再編輯。'
        : message === 'schedule-exists' ? `${termLabel(id)}已經存在。請從左側列表開啟它，或改用其他學期代碼。`
          : message === 'schedule-deleted' ? '其他管理員已刪除這個學期。請重新整理後再試。'
            : friendlyError(error));
    } finally { setSaving(false); }
  }

  async function unpublish() {
    if (busy || dirty || !selected || selected.status !== 'published') return;
    if (!window.confirm(`取消發布後，App 會改回原本內建的課表資料，直到你發布其他學期。確定取消發布${selected.term}嗎？`)) return;
    setSaving(true); clearMessages();
    try {
      await runTransaction(db!, async transaction => {
        const ref = doc(db!, COLLECTION, selected.id);
        const existing = await transaction.get(ref);
        if (existing.data()?.status !== 'published') throw new Error('schedule-changed');
        transaction.update(ref, { status: 'draft', updatedAt: serverTimestamp(), updatedBy: user.uid });
      });
      setSuccess('已取消發布，這個學期改為草稿。');
    } catch (error) {
      setActionError(error instanceof Error && error.message === 'schedule-changed' ? '這個學期的狀態已變更，請重新選取。' : friendlyError(error));
    } finally { setSaving(false); }
  }

  async function remove() {
    if (busy || !selected || selected.status !== 'draft') return;
    if (!window.confirm(`確定要刪除${selected.term}的課表草稿嗎？刪除後無法復原。`)) return;
    setSaving(true); clearMessages();
    deletingId.current = selected.id;
    try {
      await deleteDoc(doc(db!, COLLECTION, selected.id));
      setEditorOpen(false); setSelectedId(null); setClasses([]); setActiveClass(null); setDirty(false);
    } catch (error) { setActionError(friendlyError(error)); }
    finally { deletingId.current = null; setSaving(false); }
  }

  /** A draft for 公告中心: students who already have a schedule must re-import it. */
  async function draftAnnouncement() {
    if (!published || saving) return;
    setSaving(true); setActionError('');
    try {
      await addDoc(collection(db!, 'announcements'), {
        title: `${published}課表已更新`,
        body: `${published}的課表已更新。打開 CK APP 的「課表」，在選單中按「重新匯入課表」就能換成新的課表（會清除你自己修改的科目、備註和顏色）。`,
        url: '', status: 'draft', publishAt: Timestamp.now(), publishedAt: null,
        createdAt: serverTimestamp(), updatedAt: serverTimestamp(), createdBy: user.uid,
      });
      setPublished(null); setDraftCreated(true);
      setSuccess('已建立公告草稿。到「公告中心」確認內容後，按「立即發布」即可推播通知。');
    } catch (error) { setActionError(friendlyError(error)); }
    finally { setSaving(false); }
  }

  const status = selected?.status;
  const currentProblem = current ? problemFor(current.id) : undefined;
  return <>
    <main className="workspace">
      <div className="page-heading">
        <div><p className="eyebrow">CLASS SCHEDULE</p><h1>課表，一次更新全校。</h1><p className="muted">匯入各年級的課表檔案，或在表格中編輯、從 Excel 貼上。發布後 App 直接改用新學期的課表與上課時間，不必更新 App；已經有課表的同學按「重新匯入課表」就會換成新的。</p></div>
        <div className="heading-actions">
          <button className="button secondary" onClick={() => open(null, suggestedTerm())} disabled={busy}><Icon name="plus" />新增學期</button>
          <button className="button primary" onClick={() => jsonInput.current?.click()} disabled={busy}><Icon name="upload" />{importing ? '正在讀取…' : '匯入課表 JSON'}</button>
        </div>
      </div>
      <input ref={jsonInput} type="file" accept="application/json,.json" multiple hidden onChange={event => { const files = [...(event.target.files ?? [])]; event.target.value = ''; if (files.length) void importJson(files); }} />

      <div className="schedule-note">
        <span className="note-icon"><Icon name="table" size={17} /></span>
        <div><p>{loading ? '正在讀取學期…' : live.length
          ? <>App 目前顯示：{live.map(row => `${row.term}（${row.classes.length} 個班級）`).join('、')}<span>一次只會有一個學期在 App 中顯示；發布另一個學期時會自動取代。</span></>
          : <>目前沒有發布中的學期<span>發布第一個學期之前，App 會沿用原本內建的課表資料。</span></>}</p></div>
      </div>
      {!editorOpen && actionError && <p className="notice error" role="alert">{actionError}</p>}

      <div className="content-grid">
        <section className="panel list-panel" aria-labelledby="schedule-terms-title">
          <div className="panel-heading"><h2 id="schedule-terms-title">學期 <span className="count">{schedules.length}</span></h2><span className="live-dot">即時同步</span></div>
          <div className="announcement-list term-list" aria-live="polite">
            {loading ? <div className="list-empty"><span className="spinner" /><p>正在載入學期…</p></div>
              : listError ? <div className="list-empty"><Icon name="refresh" size={32} /><p className="notice error" role="alert">{listError}</p><button className="button secondary" onClick={() => setRetry(previous => previous + 1)}>重新載入</button></div>
                : schedules.length === 0 ? <div className="list-empty"><div className="empty-icon"><Icon name="table" size={28} /></div><h3>還沒有任何學期</h3><p>匯入各年級的課表 JSON 檔案，<br />一次可以選多個檔案。</p><button className="text-button" onClick={() => jsonInput.current?.click()}>匯入課表 JSON <Icon name="arrow" size={16} /></button></div>
                  : schedules.map(row => <button key={row.id} className={`announcement-row ${selectedId === row.id ? 'selected' : ''}`} onClick={() => open(row)} aria-pressed={selectedId === row.id}>
                    <div className="row-top"><ScheduleBadge status={row.status} /><span className="row-date">{formatDate(row.updatedAt)}</span></div>
                    <h3>{row.term}</h3>
                    <p>{gradeSummary(row.classes) || '沒有班級'} · 開學 {row.semesterStart}</p>
                    <div className="row-bottom"><span>{row.status === 'published' ? 'App 顯示中' : '編輯草稿'}</span><Icon name="arrow" size={16} /></div>
                  </button>)}
          </div>
          <div className="list-footer">學期代碼：學年度-學期，例如 115-2</div>
        </section>

        <section className="panel editor-panel calendar-editor" aria-labelledby="schedule-editor-title">
          {!editorOpen ? <div className="list-empty"><div className="empty-icon"><Icon name="table" size={28} /></div><h3 id="schedule-editor-title">選擇一個學期開始編輯</h3><p>從左側開啟學期，或匯入各年級的課表 JSON。<br />可以逐班檢查、修改，也能從 Excel 直接貼上整週課表。</p></div> : <>
            <div className="panel-heading">
              <div><p className="eyebrow">{selectedId ? 'TERM SCHEDULE' : 'NEW TERM'}</p><h2 id="schedule-editor-title">{isTermId(activeTerm) ? termLabel(activeTerm) : '新增學期'}</h2></div>
              {status && <ScheduleBadge status={status} />}{dirty && <span className="unsaved">尚未儲存</span>}
            </div>
            <div className="editor-form">
              <div className="schedule-fields">
                {!selectedId && <div className="field">
                  <div className="label-line"><label htmlFor="schedule-term">學期代碼 <span className="required">*</span></label>{isTermId(termId.trim()) && <span className="input-count">{termLabel(termId.trim())}</span>}</div>
                  <input id="schedule-term" value={termId} placeholder="115-2" maxLength={5} disabled={saving} onChange={event => { setTermId(event.target.value); clearProblem('termId'); changed(); }} aria-invalid={!!problems?.termId} aria-describedby={problems?.termId ? 'schedule-term-error' : 'schedule-term-help'} />
                  {problems?.termId ? <span id="schedule-term-error" className="field-error">{problems.termId}</span> : <span id="schedule-term-help" className="field-hint">例如 115-2 代表 115學年度第2學期。</span>}
                </div>}
                <div className="field">
                  <div className="label-line"><label htmlFor="schedule-start">開學日 <span className="required">*</span></label></div>
                  <input id="schedule-start" type="date" value={semesterStart} disabled={saving} onChange={event => { setSemesterStart(event.target.value); clearProblem('semesterStart'); changed(); }} aria-invalid={!!problems?.semesterStart} aria-describedby="schedule-start-help" />
                  <span id="schedule-start-help" className={problems?.semesterStart ? 'field-error' : 'field-hint'}>{problems?.semesterStart ?? '開學那一週是第 1 週（單週）。'}</span>
                </div>
                <div className="field">
                  <div className="label-line"><label htmlFor="schedule-end">學期結束日 <span className="required">*</span></label></div>
                  <input id="schedule-end" type="date" value={semesterEnd} min={semesterStart || undefined} disabled={saving} onChange={event => { setSemesterEnd(event.target.value); clearProblem('semesterEnd'); changed(); }} aria-invalid={!!problems?.semesterEnd} aria-describedby="schedule-end-help" />
                  <span id="schedule-end-help" className={problems?.semesterEnd ? 'field-error' : 'field-hint'}>{problems?.semesterEnd ?? '休業式或學期最後一天。'}</span>
                </div>
              </div>
              {source && <p className="calendar-source"><Icon name="file" size={14} />來源：{source}</p>}
              {selected && selected.dropped > 0 && <p className="notice error">這個學期有 {selected.dropped} 個班級的資料格式不正確，沒有顯示在下方，儲存後會被移除。</p>}
              {importNotes.map(note => <p key={note} className="notice neutral">{note}</p>)}

              <details className={`bell-schedule ${problems?.periods ? 'invalid' : ''}`} open={bellOpen} onToggle={event => setBellOpen(event.currentTarget.open)}>
                <summary><Icon name="clock" size={16} /><span>上課時間</span><span className="bell-range">第一節 {times[0]?.start} 開始 · 第八節 {times[7]?.end} 結束</span></summary>
                <div className="bell-grid">
                  {times.map((time, period) => <div key={period} className="bell-row">
                    <span>第{PERIOD_NAMES[period]}節</span>
                    <input id={`period-start-${period}`} type="time" aria-label={`第${PERIOD_NAMES[period]}節開始`} value={time.start} disabled={saving} onChange={event => editTime(period, 'start', event.target.value)} />
                    <span aria-hidden="true">–</span>
                    <input type="time" aria-label={`第${PERIOD_NAMES[period]}節結束`} value={time.end} disabled={saving} onChange={event => editTime(period, 'end', event.target.value)} />
                  </div>)}
                </div>
                {problems?.periods && <p className="field-error">{problems.periods}</p>}
                <button type="button" className="text-button" onClick={() => { setTimes(toTimes(DEFAULT_PERIODS)); clearProblem('periods'); changed(); }} disabled={saving}>恢復建中預設時間 <Icon name="refresh" size={14} /></button>
              </details>

              <div className="calendar-toolbar">
                <div className="grade-tabs" role="tablist" aria-label="年級">
                  {grades.map(grade => {
                    const first = classes.find(entry => entry.id[0] === grade)!;
                    const count = classes.filter(entry => entry.id[0] === grade).length;
                    return <button key={grade} type="button" role="tab" aria-selected={grade === activeGrade} className={grade === activeGrade ? 'grade-tab active' : 'grade-tab'} onClick={() => setActiveClass(first.id)}>{gradeLabel(first.id)}<span>{count}</span></button>;
                  })}
                </div>
                <span className="calendar-count">共 {classes.length} 個班級</span>
                <div className="calendar-tools">
                  <button type="button" className="button secondary" onClick={addClass} disabled={saving}><Icon name="plus" size={16} />新增班級</button>
                  <button type="button" className="button secondary" onClick={() => jsonInput.current?.click()} disabled={busy}><Icon name="upload" size={16} />匯入 JSON</button>
                  <button type="button" className="button secondary" onClick={exportJson} disabled={!isTermId(activeTerm) || !classes.length}><Icon name="download" size={16} />匯出 JSON</button>
                </div>
              </div>

              {classes.length === 0 ? <div className="timetable-empty">
                <p>這個學期還沒有班級。</p>
                <p>匯入各年級的課表 JSON（可一次選多個檔案），或按「新增班級」後在表格中輸入、從 Excel 貼上。</p>
              </div> : <>
                <div className="class-chips" aria-label={`${gradeLabel(`${activeGrade}00`)}班級`}>
                  {gradeClasses.map(entry => <button key={entry.id} type="button" title={className(entry.id)}
                    className={['class-chip', entry.id === activeClass ? 'active' : '', problemFor(entry.id) ? 'invalid' : '', isEmptyClass(entry) ? 'empty' : ''].filter(Boolean).join(' ')}
                    aria-pressed={entry.id === activeClass} onClick={() => setActiveClass(entry.id)}>{entry.id}</button>)}
                </div>

                {current && <>
                  <div className="class-heading">
                    <h3>{className(current.id)}<span>{current.id}</span></h3>
                    {gridNote && <span className="grid-note" role="status">{gridNote}</span>}
                    <button type="button" className="button secondary danger" onClick={removeClass} disabled={saving}><Icon name="trash" size={15} />移除班級</button>
                  </div>
                  {currentProblem && <p className="field-error class-problem">{currentProblem}</p>}
                  <div className="timetable-wrap">
                    <table className="timetable">
                      <thead><tr><th scope="col"><span className="visually-hidden">節次</span></th>{WEEKDAYS.map(day => <th key={day} scope="col">{WEEKDAY_LABELS[day]}</th>)}</tr></thead>
                      <tbody>
                        {PERIOD_NAMES.map((name, period) => <tr key={name}>
                          <th scope="row">第{name}節<span>{times[period]?.start}–{times[period]?.end}</span></th>
                          {WEEKDAYS.map((day, dayIndex) => {
                            const text = current.cells[day][period];
                            const cell = parseCellText(text);
                            return <td key={day} className={typeof cell === 'string' ? undefined : 'rotating'}>
                              <input id={`cell-${period}-${dayIndex}`} aria-label={`${className(current.id)} 第${name}節 ${WEEKDAY_LABELS[day]}`} value={text} maxLength={90} disabled={saving}
                                onChange={event => editCell(period, day, event.target.value)} onPaste={event => pasteInto(event, period, dayIndex)} onKeyDown={event => moveFocus(event, period, dayIndex)} />
                              {typeof cell !== 'string' && <span className="rotation" aria-hidden="true"><b>單</b>{cell.odd}<b>雙</b>{cell.even}</span>}
                            </td>;
                          })}
                        </tr>)}
                      </tbody>
                    </table>
                  </div>
                </>}
              </>}
              <p className="field-hint calendar-hint">單雙週輪替的課寫成「化學(單)/物理(雙)」。在 Excel 或 Google 試算表選取整週課表（直排節次、橫排星期一到五）複製，點第一格貼上即可；標題列與節次欄會自動略過。</p>

              {actionError && <p className="notice error" role="alert">{actionError}</p>}
              {success && <div className="notice success" role="status"><Icon name="check" size={17} /><div><p>{success}</p>
                {published && <p className="calendar-announce">已經有課表的同學，要在 App 按「重新匯入課表」才會換成新的。要通知同學嗎？<button type="button" className="text-button" onClick={() => void draftAnnouncement()} disabled={saving}>建立通知公告草稿 <Icon name="bell" size={15} /></button></p>}
                {draftCreated && <button type="button" className="text-button" onClick={onOpenAnnouncements}>前往公告中心 <Icon name="arrow" size={15} /></button>}
              </div></div>}

              <div className="editor-actions">
                {status === 'draft' && !dirty ? <button type="button" className="button secondary danger" onClick={() => void remove()} disabled={busy}><Icon name="trash" size={16} />刪除草稿</button>
                  : status === 'published' ? <button type="button" className="button secondary" onClick={() => void unpublish()} disabled={busy || dirty} title={dirty ? '請先儲存或捨棄變更' : undefined}><Icon name="archive" size={16} />取消發布</button>
                    : <span />}
                <div className="publish-actions">
                  {status === 'published'
                    ? <button type="button" className="button primary" onClick={() => void save('update')} disabled={busy || !dirty}><Icon name="check" size={17} />{saving ? '正在儲存…' : '儲存並更新 App'}</button>
                    : <>
                      <button type="button" className="button secondary" onClick={() => void save('draft')} disabled={busy || (!dirty && !!selectedId)}>{saving ? '正在儲存…' : '儲存草稿'}</button>
                      <button type="button" className="button primary" onClick={() => void save('publish')} disabled={busy}><Icon name="table" size={17} />{saving ? '正在處理…' : '發布到 App'}</button>
                    </>}
                </div>
              </div>
            </div>
          </>}
        </section>
      </div>
    </main>
    <footer className="workspace-footer">CK APP · Class Schedule<span>單雙週以開學日那週為第 1 週</span></footer>
  </>;
}

function ScheduleBadge({ status }: { status: ScheduleStatus }) {
  return <span className={`status-badge ${status}`}><span />{SCHEDULE_STATUS_LABELS[status]}</span>;
}
