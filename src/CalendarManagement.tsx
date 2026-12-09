import { useEffect, useMemo, useRef, useState } from 'react';
import type { User } from 'firebase/auth';
import { addDoc, collection, deleteDoc, doc, onSnapshot, runTransaction, serverTimestamp, Timestamp, type DocumentData } from 'firebase/firestore';
import { db, friendlyError } from './firebase';
import {
  CALENDAR_STATUS_LABELS, calendarFileJson, currentTermId, decodeEvent, DEPARTMENTS, isTermId, MAX_EVENTS, nextTermId,
  normalizeEvents, outOfTermCount, parseCalendarJson, termLabel, validateEvents,
  type CalendarEventInput, type CalendarStatus, type EventErrors, type SchoolCalendar,
} from './calendar-domain.ts';
import { CalendarPdfError, parseCalendarPdf, type PdfCalendar } from './calendar-pdf.ts';
import { formatDate } from './domain';
import { readPdfText } from './pdf-text.ts';
import { Icon } from './ui';

type StoredCalendar = SchoolCalendar & { dropped: number };
type Row = CalendarEventInput & { key: string };
type SaveMode = 'draft' | 'publish' | 'update';

let rowCounter = 0;
const toRow = (event: CalendarEventInput): Row => ({ ...event, key: `row-${++rowCounter}` });
const byDate = (a: Row, b: Row) => (a.startDate || '9') < (b.startDate || '9') ? -1 : (a.startDate || '9') > (b.startDate || '9') ? 1 : a.title < b.title ? -1 : a.title > b.title ? 1 : 0;

function dateValue(value: unknown): Date | null { return value instanceof Timestamp ? value.toDate() : null; }

function decodeCalendar(id: string, data: DocumentData): StoredCalendar | null {
  if (!isTermId(id) || typeof data.term !== 'string' || !Object.hasOwn(CALENDAR_STATUS_LABELS, data.status)
    || !Array.isArray(data.events) || typeof data.createdBy !== 'string' || typeof data.updatedBy !== 'string') return null;
  const events = data.events.map(decodeEvent).filter((event): event is CalendarEventInput => event !== null);
  return {
    id, term: data.term, status: data.status as CalendarStatus, events, source: typeof data.source === 'string' ? data.source : '',
    createdAt: dateValue(data.createdAt), updatedAt: dateValue(data.updatedAt), createdBy: data.createdBy, updatedBy: data.updatedBy,
    dropped: data.events.length - events.length,
  };
}

/** Our own messages are already in Chinese; pdf.js and the browser speak English. */
function importError(error: unknown, kind: 'PDF' | 'JSON'): string {
  if (error instanceof CalendarPdfError) return error.message;
  const name = error instanceof Error ? error.name : '';
  if (name === 'InvalidPDFException') return '這不是有效的 PDF 檔案。';
  if (name === 'PasswordException') return '這份 PDF 有密碼保護，請改用沒有密碼的檔案。';
  const message = error instanceof Error ? error.message : '';
  return /[一-鿿]/.test(message) ? message : `無法讀取這份 ${kind} 檔案，請確認檔案後重試。`;
}

export default function CalendarManagement({ user, onOpenAnnouncements }: { user: User; onOpenAnnouncements: () => void }) {
  const [calendars, setCalendars] = useState<StoredCalendar[]>([]);
  const [loading, setLoading] = useState(true);
  const [listError, setListError] = useState('');
  const [retry, setRetry] = useState(0);
  const [editorOpen, setEditorOpen] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [termId, setTermId] = useState('');
  const [rows, setRows] = useState<Row[]>([]);
  const [source, setSource] = useState('');
  const [baseline, setBaseline] = useState<number | null>(null);
  const [dirty, setDirty] = useState(false);
  const [rowErrors, setRowErrors] = useState<Map<string, EventErrors>>(() => new Map());
  const [termError, setTermError] = useState('');
  const [staffOnly, setStaffOnly] = useState<CalendarEventInput[]>([]);
  const [unparsed, setUnparsed] = useState<string[]>([]);
  const [search, setSearch] = useState('');
  const [actionError, setActionError] = useState('');
  const [success, setSuccess] = useState('');
  const [published, setPublished] = useState<string | null>(null);
  const [draftCreated, setDraftCreated] = useState(false);
  const [saving, setSaving] = useState(false);
  const [importing, setImporting] = useState(false);
  const pdfInput = useRef<HTMLInputElement>(null);
  const jsonInput = useRef<HTMLInputElement>(null);
  // updatedAt of the version a save just replaced: the transaction resolves
  // before the listener delivers the new version, so that one is stale.
  const replacedVersion = useRef<number | null | undefined>(undefined);
  // The open term as the list last showed it, and one this editor is deleting,
  // to tell a deletion elsewhere from a term not yet in the list or our own.
  const seenId = useRef<string | null>(null);
  const deletingId = useRef<string | null>(null);

  const selected = calendars.find(row => row.id === selectedId);
  const live = calendars.filter(row => row.status === 'published');
  const activeTerm = selectedId ?? termId.trim();
  const busy = saving || importing || loading || !!listError;
  const query = search.trim();
  const visibleRows = query ? rows.filter(row => row.title.includes(query) || (row.department ?? '').includes(query) || row.startDate.includes(query) || row.endDate.includes(query)) : rows;
  const outOfTerm = useMemo(() => (isTermId(activeTerm) ? outOfTermCount(activeTerm, rows) : 0), [activeTerm, rows]);

  useEffect(() => {
    setLoading(true); setListError('');
    return onSnapshot(collection(db!, 'schoolCalendars'), snapshot => {
      const records = snapshot.docs.map(item => decodeCalendar(item.id, item.data({ serverTimestamps: 'estimate' })))
        .filter((item): item is StoredCalendar => item !== null)
        .sort((a, b) => (a.id < b.id ? 1 : -1));
      setCalendars(records); setLoading(false);
      setListError(records.length !== snapshot.docs.length ? '部分學期資料格式不正確，請由專案管理者檢查資料。' : '');
    }, error => { setCalendars([]); setLoading(false); setListError(friendlyError(error)); });
  }, [retry]);

  // Another admin's save shows up here unless this editor holds unsaved changes.
  useEffect(() => {
    if (dirty || !selected) return;
    const version = selected.updatedAt?.getTime() ?? null;
    if (replacedVersion.current !== undefined) {
      if (version === replacedVersion.current) return;
      replacedVersion.current = undefined;
    }
    setTermId(selected.id); setRows(selected.events.map(toRow)); setSource(selected.source);
    setBaseline(version);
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

  function clearMessages() { setActionError(''); setSuccess(''); setPublished(null); setDraftCreated(false); }

  function confirmDiscard(): boolean {
    return !dirty || window.confirm('目前有尚未儲存的變更。要捨棄變更嗎？');
  }

  function open(calendar: StoredCalendar | null, newTermId = '') {
    if (saving || !confirmDiscard()) return;
    setEditorOpen(true); setSelectedId(calendar?.id ?? null); setTermId(calendar?.id ?? newTermId);
    setRows(calendar ? calendar.events.map(toRow) : []); setSource(calendar?.source ?? '');
    setBaseline(calendar?.updatedAt?.getTime() ?? null); setDirty(false);
    setRowErrors(new Map()); setTermError(''); setStaffOnly([]); setUnparsed([]); setSearch(''); clearMessages();
  }

  function suggestedTerm(): string {
    const latest = calendars[0]?.id;
    return latest ? nextTermId(latest) : currentTermId();
  }

  /** Puts imported events in the editor for review; nothing is saved yet. */
  function loadImport(id: string, events: CalendarEventInput[], fileName: string, extra: { source?: string; staffOnly?: CalendarEventInput[]; unparsed?: string[]; skipped?: number } = {}) {
    const existing = calendars.find(row => row.id === id);
    const sameTerm = editorOpen && activeTerm === id;
    if (!sameTerm && !confirmDiscard()) return;
    const replacing = sameTerm ? rows.length : existing?.events.length ?? 0;
    if (replacing && !window.confirm(`${termLabel(id)}已有 ${replacing} 筆活動。要以匯入的 ${events.length} 筆活動取代嗎？\n儲存之前，App 不會有任何變更。`)) return;
    if (!sameTerm) {
      setSelectedId(existing ? id : null);
      setBaseline(existing?.updatedAt?.getTime() ?? null);
    }
    // A Data repo file names the PDF it came from; keep that as the source.
    setEditorOpen(true); setTermId(id); setRows(events.map(toRow)); setSource(extra.source || fileName); setDirty(true);
    setRowErrors(new Map()); setTermError(''); setSearch(''); clearMessages();
    setStaffOnly(extra.staffOnly ?? []); setUnparsed(extra.unparsed ?? []);
    const skipped = extra.skipped ? `，另有 ${extra.skipped} 筆格式不正確而略過` : '';
    setSuccess(`已從「${fileName}」讀取 ${termLabel(id)}的 ${events.length} 筆活動${skipped}。請檢查內容，再儲存草稿或發布。`);
  }

  async function importPdf(file: File) {
    setImporting(true); clearMessages();
    try {
      const pages = await readPdfText(file);
      let parsed: PdfCalendar;
      try {
        parsed = parseCalendarPdf(pages);
      } catch (error) {
        if (!(error instanceof CalendarPdfError) || error.code !== 'no-term') throw error;
        const answer = window.prompt('無法從 PDF 標題判斷學期。請輸入學期代碼（例如 115-2 代表 115學年度第2學期）：', editorOpen && isTermId(activeTerm) ? activeTerm : suggestedTerm());
        if (answer === null) return;
        if (!isTermId(answer.trim())) throw new Error('學期代碼的格式是「學年度-學期」，例如 115-2。');
        parsed = parseCalendarPdf(pages, answer.trim());
      }
      loadImport(parsed.termId, parsed.events, file.name, { staffOnly: parsed.staffOnly, unparsed: parsed.unparsed });
    } catch (error) {
      setActionError(importError(error, 'PDF'));
    } finally { setImporting(false); }
  }

  async function importJson(file: File) {
    setImporting(true); clearMessages();
    try {
      const parsed = parseCalendarJson(await file.text());
      let id = parsed.termId ?? (editorOpen && isTermId(activeTerm) ? activeTerm : null);
      if (!id) {
        const answer = window.prompt('檔案沒有標示學期。請輸入學期代碼（例如 115-2）：', suggestedTerm());
        if (answer === null) return;
        if (!isTermId(answer.trim())) throw new Error('學期代碼的格式是「學年度-學期」，例如 115-2。');
        id = answer.trim();
      }
      loadImport(id, parsed.events, file.name, { source: parsed.source, skipped: parsed.skipped });
    } catch (error) {
      setActionError(importError(error, 'JSON'));
    } finally { setImporting(false); }
  }

  function exportJson() {
    if (!isTermId(activeTerm)) return;
    const blob = new Blob([calendarFileJson(activeTerm, rows, source)], { type: 'application/json' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `${activeTerm}.json`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }

  function edit(key: string, patch: Partial<CalendarEventInput>) {
    setRows(previous => previous.map(row => (row.key === key ? { ...row, ...patch } : row)));
    setDirty(true); setSuccess(''); setPublished(null); setDraftCreated(false);
    setRowErrors(previous => {
      if (!previous.has(key)) return previous;
      const next = new Map(previous);
      const errors = { ...next.get(key) };
      for (const field of Object.keys(patch)) delete errors[field as keyof EventErrors];
      if (patch.startDate !== undefined) delete errors.endDate;
      if (Object.keys(errors).length) next.set(key, errors); else next.delete(key);
      return next;
    });
  }

  function addRow() {
    const row = toRow({ title: '', startDate: '', endDate: '', department: null, tentative: false, approximate: false });
    setRows(previous => [row, ...previous]); setDirty(true); setSearch(''); setSuccess(''); setPublished(null);
    requestAnimationFrame(() => document.getElementById(`title-${row.key}`)?.focus());
  }

  function removeRow(key: string) {
    setRows(previous => previous.filter(row => row.key !== key)); setDirty(true); setSuccess(''); setPublished(null);
    setRowErrors(previous => { const next = new Map(previous); next.delete(key); return next; });
  }

  function addStaffOnly() {
    setRows(previous => [...previous, ...staffOnly.map(toRow)].sort(byDate));
    setStaffOnly([]); setDirty(true);
  }

  async function save(mode: SaveMode) {
    if (busy) return;
    clearMessages();
    const id = activeTerm;
    if (!isTermId(id)) {
      setTermError('請輸入學期代碼，例如 115-2（115學年度第2學期）');
      document.getElementById('calendar-term')?.focus();
      return;
    }
    const errors = validateEvents(rows);
    if (errors.size) {
      const byKey = new Map([...errors].map(([index, value]) => [rows[index].key, value]));
      setRowErrors(byKey); setSearch('');
      setActionError(`有 ${errors.size} 筆活動需要修正，請檢查標示紅框的欄位。`);
      const [firstKey, firstErrors] = [...byKey][0];
      requestAnimationFrame(() => document.getElementById(`${Object.keys(firstErrors)[0]}-${firstKey}`)?.focus());
      return;
    }
    if (!rows.length) { setActionError('請至少加入一筆活動。'); return; }
    if (rows.length > MAX_EVENTS) { setActionError(`一個學期最多 ${MAX_EVENTS} 筆活動。`); return; }
    const events = normalizeEvents(rows);
    const replaced = mode === 'publish' ? live.filter(row => row.id !== id) : [];
    if (mode === 'publish' && !window.confirm(`發布後，App 的行事曆會改為顯示${termLabel(id)}的 ${events.length} 筆活動${replaced.length ? `，取代目前的${replaced.map(row => row.term).join('、')}` : ''}。\n\n確定發布嗎？`)) return;
    if (mode === 'update' && !window.confirm('這個學期正在 App 中顯示，儲存後會立即更新 App 的行事曆。確定儲存嗎？')) return;

    setSaving(true);
    try {
      await runTransaction(db!, async transaction => {
        const ref = doc(db!, 'schoolCalendars', id);
        const current = await transaction.get(ref);
        const others = await Promise.all(replaced.map(row => transaction.get(doc(db!, 'schoolCalendars', row.id))));
        const data = { term: termLabel(id), status: mode === 'draft' ? 'draft' : 'published', events, source, updatedAt: serverTimestamp(), updatedBy: user.uid };
        if (selectedId) {
          if (!current.exists()) throw new Error('calendar-deleted');
          if ((dateValue(current.data().updatedAt)?.getTime() ?? null) !== baseline) throw new Error('calendar-changed');
          transaction.update(ref, data);
        } else {
          if (current.exists()) throw new Error('calendar-exists');
          transaction.set(ref, { ...data, createdAt: serverTimestamp(), createdBy: user.uid });
        }
        for (const other of others) {
          if (other.exists() && other.data().status === 'published') transaction.update(other.ref, { status: 'draft', updatedAt: serverTimestamp(), updatedBy: user.uid });
        }
      });
      replacedVersion.current = selectedId ? baseline : undefined;
      setSelectedId(id); setRows(events.map(toRow)); setDirty(false); setRowErrors(new Map()); setStaffOnly([]); setUnparsed([]);
      if (mode === 'draft') setSuccess('草稿已儲存。App 不會顯示草稿；確認內容後再發布。');
      else {
        setSuccess(mode === 'publish' ? `已發布${termLabel(id)}。App 下次更新資料時（開啟 App 或約一小時內）就會顯示新的行事曆。` : 'App 的行事曆已更新。');
        setPublished(termLabel(id));
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : '';
      setActionError(message === 'calendar-changed' ? '其他管理員已更新這個學期。請重新選取學期，確認最新內容後再編輯。'
        : message === 'calendar-exists' ? `${termLabel(id)}已經存在。請從左側列表開啟它，或改用其他學期代碼。`
          : message === 'calendar-deleted' ? '其他管理員已刪除這個學期。請重新整理後再試。'
            : friendlyError(error));
    } finally { setSaving(false); }
  }

  async function unpublish() {
    if (busy || dirty || !selected || selected.status !== 'published') return;
    if (!window.confirm(`取消發布後，App 將不再顯示${selected.term}的行事曆，直到你發布其他學期。確定取消發布嗎？`)) return;
    setSaving(true); clearMessages();
    try {
      await runTransaction(db!, async transaction => {
        const ref = doc(db!, 'schoolCalendars', selected.id);
        const current = await transaction.get(ref);
        if (current.data()?.status !== 'published') throw new Error('calendar-changed');
        transaction.update(ref, { status: 'draft', updatedAt: serverTimestamp(), updatedBy: user.uid });
      });
      setSuccess('已取消發布，這個學期改為草稿。');
    } catch (error) {
      setActionError(error instanceof Error && error.message === 'calendar-changed' ? '這個學期的狀態已變更，請重新選取。' : friendlyError(error));
    } finally { setSaving(false); }
  }

  async function remove() {
    if (busy || !selected || selected.status !== 'draft') return;
    if (!window.confirm(`確定要刪除${selected.term}的草稿嗎？刪除後無法復原。`)) return;
    setSaving(true); clearMessages();
    deletingId.current = selected.id;
    try {
      await deleteDoc(doc(db!, 'schoolCalendars', selected.id));
      setEditorOpen(false); setSelectedId(null); setRows([]); setDirty(false);
    } catch (error) { setActionError(friendlyError(error)); }
    finally { deletingId.current = null; setSaving(false); }
  }

  /** The "combine with notifications" half: a draft for 公告中心 to publish and push. */
  async function draftAnnouncement() {
    if (!published || saving) return;
    setSaving(true); setActionError('');
    try {
      await addDoc(collection(db!, 'announcements'), {
        title: `${published}行事曆已更新`,
        body: `${published}的學校行事曆已更新。打開 CK APP 的「行事曆」，就能查看段考、放假與學校的重要活動。`,
        url: '', status: 'draft', publishAt: Timestamp.now(), publishedAt: null,
        createdAt: serverTimestamp(), updatedAt: serverTimestamp(), createdBy: user.uid,
      });
      setPublished(null); setDraftCreated(true);
      setSuccess('已建立公告草稿。到「公告中心」確認內容後，按「立即發布」即可推播通知。');
    } catch (error) { setActionError(friendlyError(error)); }
    finally { setSaving(false); }
  }

  const status = selected?.status;
  return <>
    <main className="workspace">
      <div className="page-heading">
        <div><p className="eyebrow">SCHOOL CALENDAR</p><h1>行事曆，上傳就更新。</h1><p className="muted">上傳學校的行事曆 PDF，確認活動後發布。App 的行事曆、課表與「今天」頁會直接改用新學期，不必更新 App。</p></div>
        <div className="heading-actions">
          <button className="button secondary" onClick={() => open(null, suggestedTerm())} disabled={busy}><Icon name="plus" />新增學期</button>
          <button className="button primary" onClick={() => pdfInput.current?.click()} disabled={busy}><Icon name="upload" />{importing ? '正在讀取…' : '匯入行事曆 PDF'}</button>
        </div>
      </div>
      <input ref={pdfInput} type="file" accept="application/pdf,.pdf" hidden onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; if (file) void importPdf(file); }} />
      <input ref={jsonInput} type="file" accept="application/json,.json" hidden onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; if (file) void importJson(file); }} />

      <div className="schedule-note">
        <span className="note-icon"><Icon name="calendar" size={17} /></span>
        <div><p>{loading ? '正在讀取學期…' : live.length
          ? <>App 目前顯示：{live.map(row => `${row.term}（${row.events.length} 筆活動）`).join('、')}<span>一次只會有一個學期在 App 中顯示；發布另一個學期時會自動取代。</span></>
          : <>目前沒有發布中的學期<span>發布第一個學期之前，App 會沿用原本的行事曆資料。</span></>}</p></div>
      </div>
      {!editorOpen && actionError && <p className="notice error" role="alert">{actionError}</p>}

      <div className="content-grid">
        <section className="panel list-panel" aria-labelledby="terms-title">
          <div className="panel-heading"><h2 id="terms-title">學期 <span className="count">{calendars.length}</span></h2><span className="live-dot">即時同步</span></div>
          <div className="announcement-list term-list" aria-live="polite">
            {loading ? <div className="list-empty"><span className="spinner" /><p>正在載入學期…</p></div>
              : listError ? <div className="list-empty"><Icon name="refresh" size={32} /><p className="notice error" role="alert">{listError}</p><button className="button secondary" onClick={() => setRetry(previous => previous + 1)}>重新載入</button></div>
                : calendars.length === 0 ? <div className="list-empty"><div className="empty-icon"><Icon name="calendar" size={28} /></div><h3>還沒有任何學期</h3><p>匯入學校提供的行事曆 PDF，<br />系統會自動讀出每一筆活動。</p><button className="text-button" onClick={() => pdfInput.current?.click()}>匯入行事曆 PDF <Icon name="arrow" size={16} /></button></div>
                  : calendars.map(row => <button key={row.id} className={`announcement-row ${selectedId === row.id ? 'selected' : ''}`} onClick={() => open(row)} aria-pressed={selectedId === row.id}>
                    <div className="row-top"><CalendarBadge status={row.status} /><span className="row-date">{formatDate(row.updatedAt)}</span></div>
                    <h3>{row.term}</h3>
                    <p>{row.events.length} 筆活動{row.events.length ? ` · ${row.events[0].startDate} – ${row.events.reduce((last, event) => (event.endDate > last ? event.endDate : last), '')}` : ''}</p>
                    <div className="row-bottom"><span>{row.status === 'published' ? 'App 顯示中' : '編輯草稿'}</span><Icon name="arrow" size={16} /></div>
                  </button>)}
          </div>
          <div className="list-footer">學期代碼：學年度-學期，例如 115-2</div>
        </section>

        <section className="panel editor-panel calendar-editor" aria-labelledby="calendar-editor-title">
          {!editorOpen ? <div className="list-empty"><div className="empty-icon"><Icon name="calendar" size={28} /></div><h3 id="calendar-editor-title">選擇一個學期開始編輯</h3><p>從左側開啟學期，或匯入學校的行事曆 PDF。<br />匯入後可以逐筆檢查、修改，再發布到 App。</p></div> : <>
            <div className="panel-heading">
              <div><p className="eyebrow">{selectedId ? 'TERM CALENDAR' : 'NEW TERM'}</p><h2 id="calendar-editor-title">{isTermId(activeTerm) ? termLabel(activeTerm) : '新增學期'}</h2></div>
              {status && <CalendarBadge status={status} />}{dirty && <span className="unsaved">尚未儲存</span>}
            </div>
            <div className="editor-form">
              {!selectedId && <div className="field term-field">
                <div className="label-line"><label htmlFor="calendar-term">學期代碼 <span className="required">*</span></label>{isTermId(termId.trim()) && <span className="input-count">{termLabel(termId.trim())}</span>}</div>
                <input id="calendar-term" value={termId} placeholder="115-2" maxLength={5} disabled={saving} onChange={event => { setTermId(event.target.value); setTermError(''); setDirty(true); }} aria-invalid={!!termError} aria-describedby={termError ? 'calendar-term-error' : 'calendar-term-help'} />
                {termError ? <span id="calendar-term-error" className="field-error">{termError}</span> : <span id="calendar-term-help" className="field-hint">格式為「學年度-學期」，例如 115-2 代表 115學年度第2學期。</span>}
              </div>}
              {source && <p className="calendar-source"><Icon name="file" size={14} />來源：{source}</p>}
              {selected && selected.dropped > 0 && <p className="notice error">這個學期有 {selected.dropped} 筆活動格式不正確，沒有顯示在下方，儲存後會被移除。</p>}
              {unparsed.length > 0 && <p className="notice error">PDF 中有 {unparsed.length} 個日期無法辨識（{unparsed.join('、')}），這些活動沒有匯入，請手動新增。</p>}
              {outOfTerm > 0 && <p className="notice neutral">有 {outOfTerm} 筆活動的日期不在{termLabel(activeTerm)}的期間內，請確認年份是否正確。</p>}
              {staffOnly.length > 0 && <details className="notice neutral staff-only">
                <summary>已略過 {staffOnly.length} 筆教職員事項（會議、研習、教研會等）</summary>
                <ul>{staffOnly.map((event, index) => <li key={index}><span>{event.startDate}</span>{event.title}</li>)}</ul>
                <button type="button" className="text-button" onClick={addStaffOnly}>全部加入行事曆 <Icon name="plus" size={15} /></button>
              </details>}

              <div className="calendar-toolbar">
                <label className="calendar-search"><Icon name="search" size={16} /><span className="visually-hidden">搜尋活動</span><input type="search" value={search} placeholder="搜尋活動、處室或日期" onChange={event => setSearch(event.target.value)} /></label>
                <span className="calendar-count">{query ? `${visibleRows.length} / ` : ''}{rows.length} 筆活動</span>
                <div className="calendar-tools">
                  <button type="button" className="button secondary" onClick={addRow} disabled={saving}><Icon name="plus" size={16} />新增活動</button>
                  <button type="button" className="button secondary" onClick={() => pdfInput.current?.click()} disabled={busy}><Icon name="upload" size={16} />匯入 PDF</button>
                  <button type="button" className="button secondary" onClick={() => jsonInput.current?.click()} disabled={busy}><Icon name="upload" size={16} />匯入 JSON</button>
                  <button type="button" className="button secondary" onClick={exportJson} disabled={!isTermId(activeTerm) || !rows.length}><Icon name="download" size={16} />匯出 JSON</button>
                </div>
              </div>

              <div className="calendar-table-wrap">
                <table className="calendar-table">
                  <thead><tr><th scope="col">開始</th><th scope="col">結束</th><th scope="col">活動名稱</th><th scope="col">處室</th><th scope="col">標記</th><th scope="col"><span className="visually-hidden">刪除</span></th></tr></thead>
                  <tbody>
                    {visibleRows.length === 0 ? <tr><td colSpan={6} className="calendar-empty">{query ? '沒有符合搜尋的活動。' : '還沒有活動。匯入 PDF，或按「新增活動」逐筆輸入。'}</td></tr>
                      : visibleRows.map(row => {
                        const errors = rowErrors.get(row.key) ?? {};
                        const message = errors.title ?? errors.startDate ?? errors.endDate ?? errors.department;
                        return <tr key={row.key} className={message ? 'invalid' : undefined}>
                          <td><input id={`startDate-${row.key}`} type="date" aria-label="開始日期" value={row.startDate} disabled={saving} aria-invalid={!!errors.startDate} onChange={event => edit(row.key, { startDate: event.target.value, ...(!row.endDate || row.endDate < event.target.value ? { endDate: event.target.value } : {}) })} /></td>
                          <td><input id={`endDate-${row.key}`} type="date" aria-label="結束日期" value={row.endDate} min={row.startDate || undefined} disabled={saving} aria-invalid={!!errors.endDate} onChange={event => edit(row.key, { endDate: event.target.value })} /></td>
                          <td className="calendar-title-cell">
                            <input id={`title-${row.key}`} aria-label="活動名稱" value={row.title} maxLength={200} placeholder="活動名稱" disabled={saving} aria-invalid={!!errors.title} onChange={event => edit(row.key, { title: event.target.value })} />
                            {message && <span className="field-error">{message}</span>}
                          </td>
                          <td><select id={`department-${row.key}`} aria-label="處室" value={row.department ?? ''} disabled={saving} onChange={event => edit(row.key, { department: event.target.value || null })}>
                            <option value="">—</option>
                            {[...new Set([...DEPARTMENTS, ...(row.department ? [row.department] : [])])].map(name => <option key={name} value={name}>{name}</option>)}
                          </select></td>
                          <td className="calendar-flags">
                            <label title="學校尚未確定日期"><input type="checkbox" checked={row.tentative} disabled={saving} onChange={event => edit(row.key, { tentative: event.target.checked })} />暫定</label>
                            <label title="只知道上旬、中旬、下旬或月底"><input type="checkbox" checked={row.approximate} disabled={saving} onChange={event => edit(row.key, { approximate: event.target.checked })} />約略</label>
                          </td>
                          <td><button type="button" className="icon-button" aria-label={`刪除「${row.title || '未命名活動'}」`} onClick={() => removeRow(row.key)} disabled={saving}><Icon name="trash" size={16} /></button></td>
                        </tr>;
                      })}
                  </tbody>
                </table>
              </div>
              <p className="field-hint calendar-hint">儲存時會依日期排序。「暫定」與「約略」會在 App 中標示日期尚未確定；處室對應 PDF 中的 ★◆▲■◎● 圖例。</p>

              {actionError && <p className="notice error" role="alert">{actionError}</p>}
              {success && <div className="notice success" role="status"><Icon name="check" size={17} /><div><p>{success}</p>
                {published && <p className="calendar-announce">要通知同學嗎？<button type="button" className="text-button" onClick={() => void draftAnnouncement()} disabled={saving}>建立通知公告草稿 <Icon name="bell" size={15} /></button></p>}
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
                      <button type="button" className="button primary" onClick={() => void save('publish')} disabled={busy}><Icon name="calendar" size={17} />{saving ? '正在處理…' : '發布到 App'}</button>
                    </>}
                </div>
              </div>
            </div>
          </>}
        </section>
      </div>
    </main>
    <footer className="workspace-footer">CK APP · School Calendar<span>日期以台北時間為準</span></footer>
  </>;
}

function CalendarBadge({ status }: { status: CalendarStatus }) {
  return <span className={`status-badge ${status}`}><span />{CALENDAR_STATUS_LABELS[status]}</span>;
}
