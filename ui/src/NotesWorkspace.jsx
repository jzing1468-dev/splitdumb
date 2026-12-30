/**
 * NotesWorkspace — the notes view state machine (Proposal D), extracted from
 * NotesSheet so it can be embedded in the Group info sheet. NO sheet chrome:
 * no scrim, no dialog wrapper, no header title — the container shows its own.
 *
 * The workspace stays mounted (returns null while inactive) so query, sort,
 * selection and unsaved drafts survive closing the sheet and switching
 * sections. Drafts are in-memory only; bodies never touch localStorage.
 *
 * Mutations reconcile the returned saved record into an overlay so the index
 * and reader update immediately, before the parent's refresh lands. Edits
 * send expected_revision captured when the draft starts; a 409 surfaces as
 * error.status + error.note / error.body (client/src/api.js request()).
 *
 * Props:
 *   - active: bool — true while visible; false keeps state, renders null
 *   - notes: array of { id, title, body, pinned, author_name, created_at, updated_at, revision }
 *   - members, actor: kept for parity with the rest of the shared UI
 *   - adapter: { addNote(data), editNote(id, data), deleteNote(id) }
 *   - onRefresh: () => void (refetch group data after mutations)
 *   - onEscapeBottom: () => void — Escape at the top (index) level;
 *       standalone sheet: close the sheet; embedded: back to the Stay section
 *   - onCloseRequest: () => void — explicit close (✕ / scrim click) after the
 *       dirty-editor warning; both wrappers pass their sheet close
 *   - ref: { requestClose() } — dirty-checked close for the wrapper's chrome
 */
import { useState, useEffect, useMemo, useRef, useImperativeHandle } from 'react';
import ConfirmDialog from './ConfirmDialog';
import NotesIndex from './NotesIndex';
import NoteReader from './NoteReader';
import NoteEditor from './NoteEditor';
import { searchNotes, sortNotes, toggleNoteTaskLine } from './noteSearch';
import { copyText } from './clipboard';
import { useI18n } from './i18n';

function NotesWorkspace({ ref, active = false, notes = [], members = [], actor, adapter, onRefresh, onCountChange, onEscapeBottom, onCloseRequest }) {
  const { t } = useI18n();
  const [view, setView] = useState('index');          // 'index' | 'reader' | 'editor'
  const [selectedId, setSelectedId] = useState(null); // note id (string); 'new' while drafting
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState('updated');        // 'updated' | 'title'
  const [drafts, setDrafts] = useState({});           // { [id]: { title, body, base } }
  const [overlay, setOverlay] = useState({});         // { [id]: savedNote | null }
  const [saving, setSaving] = useState(false);
  const [taskPending, setTaskPending] = useState(false);
  const [error, setError] = useState('');
  const [conflict, setConflict] = useState(null);     // current server note from a 409
  const [confirm, setConfirm] = useState(null);

  const searchRef = useRef(null);
  const savingRef = useRef(false); // synchronous guard, including same-tick shortcuts
  const taskSavingRef = useRef(false);
  // Escape handling reads the latest state through a ref so one listener suffices
  const escapeRef = useRef(() => {});

  const templates = useMemo(() => [
    { key: 'itinerary', label: t('trip.tplItinerary'), title: t('trip.tplItineraryTitle'), body: t('trip.tplItineraryBody') },
    { key: 'food', label: t('trip.tplFood'), title: t('trip.tplFoodTitle'), body: t('trip.tplFoodBody') },
    { key: 'house', label: t('trip.tplHouse'), title: t('trip.tplHouseTitle'), body: t('trip.tplHouseBody') },
    { key: 'packing', label: t('trip.tplPacking'), title: t('trip.tplPackingTitle'), body: t('trip.tplPackingBody') },
  ], [t]);

  // Notes with reconciled mutation results overlaid. An overlay entry wins
  // only while it is at least as fresh as the props row (revision compare), so
  // a later refetch with newer data is never masked by a stale saved record.
  const effectiveNotes = useMemo(() => {
    const list = Array.isArray(notes) ? notes : [];
    const out = [];
    for (const n of list) {
      const o = overlay[String(n.id)];
      if (o === null) continue; // locally deleted, refetch not landed yet
      if (o && (o.revision ?? 0) >= (n.revision ?? 0)) { out.push(o); continue; }
      out.push(n);
    }
    const seen = new Set(list.map(n => String(n.id)));
    for (const [id, o] of Object.entries(overlay)) {
      if (o && !seen.has(id)) out.push(o); // created locally, not yet in props
    }
    return out;
  }, [notes, overlay]);

  useEffect(() => {
    onCountChange?.(effectiveNotes.length);
  }, [effectiveNotes.length, onCountChange]);

  // Retire acknowledged saved rows so a later remote deletion is visible.
  // Keep local deletion tombstones for this workspace's lifetime: an already
  // empty props array is not proof that a post-delete refresh has arrived.
  // UUIDs are never reused, so an old snapshot must never restore these IDs.
  useEffect(() => {
    setOverlay(prev => {
      const next = { ...prev };
      let changed = false;
      for (const [id, saved] of Object.entries(prev)) {
        const row = notes.find(n => String(n.id) === id);
        if (saved && row && (row.revision ?? 0) >= (saved.revision ?? 0)) {
          delete next[id];
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [notes, overlay]);

  const noteById = (id) => effectiveNotes.find(n => String(n.id) === String(id)) || null;
  const baseDraftOf = (id) => {
    const n = id === 'new' ? null : noteById(id);
    const base = { title: n?.title || '', body: n?.body || '', revision: n?.revision };
    return { title: base.title, body: base.body, base };
  };
  const isDirty = (id) => {
    const d = drafts[id];
    if (!d) return false;
    const base = d.base;
    return (d.title || '') !== base.title || (d.body || '') !== base.body;
  };

  const discardDraft = (id) => setDrafts(prev => {
    const next = { ...prev };
    delete next[id];
    return next;
  });

  const openEditor = (id) => {
    setDrafts(prev => (prev[id] ? prev : { ...prev, [id]: baseDraftOf(id) }));
    setSelectedId(String(id));
    setView('editor');
    setError('');
    setConflict(null);
  };

  const openTemplate = (tpl) => {
    const apply = () => {
      setDrafts(prev => ({
        ...prev,
        new: { title: tpl.title, body: tpl.body, base: { title: '', body: '', revision: undefined } },
      }));
      setSelectedId('new');
      setView('editor');
      setError('');
      setConflict(null);
    };
    if (drafts.new && isDirty('new')) {
      askDiscard(apply);
      return;
    }
    apply();
  };

  const quickAddNote = async (rawText) => {
    const text = String(rawText || '').trim();
    if (!text || !adapter?.addNote) return null;
    const saved = await adapter.addNote({ body: text, pinned: false });
    setOverlay(prev => ({ ...prev, [String(saved.id)]: saved }));
    setError('');
    if (onRefresh) onRefresh();
    return saved;
  };

  const goView = (dest) => {
    if (dest === 'reader' && selectedId !== 'new' && noteById(selectedId)) setView('reader');
    else setView('index');
  };

  const askDiscard = (after) => setConfirm({
    title: t('trip.discardTitle'),
    message: t('trip.discardMsg'),
    confirmLabel: t('trip.discard'),
    action: after,
  });

  const leaveEditor = (dest) => {
    if (savingRef.current) return;
    if (isDirty(selectedId)) {
      askDiscard(() => { discardDraft(selectedId); goView(dest); });
      return;
    }
    discardDraft(selectedId);
    goView(dest);
  };

  // Explicit close (✕ / scrim): warn on a dirty editor, then hand off to the container.
  const requestClose = () => {
    if (savingRef.current) return;
    if (view === 'editor' && isDirty(selectedId)) {
      askDiscard(() => { discardDraft(selectedId); setView('index'); onCloseRequest?.(); });
      return;
    }
    if (view === 'editor') { discardDraft(selectedId); setView('index'); }
    onCloseRequest?.();
  };
  useImperativeHandle(ref, () => ({ requestClose }), [view, selectedId, drafts, notes, overlay, onCloseRequest]);

  const saveDraft = async () => {
    if (savingRef.current) return;
    const id = selectedId;
    const draft = drafts[id];
    if (!draft || !(draft.body || '').trim() || !adapter) return;
    savingRef.current = true;
    setSaving(true);
    setError('');
    try {
      let saved;
      if (id === 'new') {
        saved = await adapter.addNote({ title: draft.title, body: draft.body });
      } else {
        saved = await adapter.editNote(id, { title: draft.title, body: draft.body, expected_revision: draft.base.revision });
      }
      setOverlay(prev => ({ ...prev, [String(saved.id)]: saved }));
      discardDraft(id);
      setConflict(null);
      setSelectedId(String(saved.id));
      setView('reader');
      if (onRefresh) onRefresh();
    } catch (err) {
      if (err && err.status === 409 && err.note) {
        setOverlay(prev => ({ ...prev, [String(err.note.id)]: err.note }));
        setConflict(err.note);
      } else {
        setError((err && err.message) || t('common.saveFailed'));
      }
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const loadLatest = () => {
    if (!conflict) return;
    const id = String(conflict.id);
    const base = { title: conflict.title || '', body: conflict.body || '', revision: conflict.revision };
    setDrafts(prev => ({ ...prev, [id]: { title: base.title, body: base.body, base } }));
    setOverlay(prev => ({ ...prev, [id]: conflict }));
    setConflict(null);
    setError('');
  };

  const keepMine = async () => {
    const id = selectedId;
    const draft = drafts[id] || { title: '', body: '' };
    const ok = await copyText(`${draft.title ? draft.title + '\n\n' : ''}${draft.body}`);
    if (!ok) {
      setError(t('trip.copyFailed'));
      return;
    }
    discardDraft(id);
    setConflict(null);
    setError('');
    goView('reader');
  };

  const togglePin = async (note) => {
    if (!adapter) return;
    try {
      const saved = await adapter.editNote(note.id, { pinned: !note.pinned, expected_revision: note.revision });
      setOverlay(prev => ({ ...prev, [String(saved.id)]: saved }));
      if (onRefresh) onRefresh();
    } catch (err) {
      if (err && err.status === 409 && err.note) {
        setOverlay(prev => ({ ...prev, [String(err.note.id)]: err.note }));
        setError(t('trip.concurrentUpdateNotice'));
      } else {
        setError((err && err.message) || t('common.actionFailed'));
      }
    }
  };

  const toggleTask = async (note, lineIndex) => {
    const nextBody = toggleNoteTaskLine(note?.body, lineIndex);
    if (!nextBody || !adapter?.editNote || taskSavingRef.current) return;
    taskSavingRef.current = true;
    setTaskPending(true);
    setError('');
    try {
      const saved = await adapter.editNote(note.id, { body: nextBody, expected_revision: note.revision });
      setOverlay(prev => ({ ...prev, [String(saved.id)]: saved }));
      const noteKey = String(note.id);
      if (drafts[noteKey] && !isDirty(noteKey)) discardDraft(noteKey);
      if (onRefresh) onRefresh();
    } catch (err) {
      if (err && err.status === 409 && err.note) {
        setOverlay(prev => ({ ...prev, [String(err.note.id)]: err.note }));
        setError(t('trip.concurrentUpdateNotice'));
      } else {
        setError((err && err.message) || t('common.saveFailed'));
      }
    } finally {
      taskSavingRef.current = false;
      setTaskPending(false);
    }
  };

  const askDelete = (note) => setConfirm({
    title: t('trip.deleteNoteTitle'),
    message: String(note.title || '').trim()
      ? t('trip.deleteNoteNamedMsg', { title: note.title })
      : t('trip.deleteNoteUnnamedMsg'),
    confirmLabel: t('common.delete'),
    showTrash: true,
    action: async () => {
      if (!adapter) return;
      try {
        await adapter.deleteNote(note.id);
        setOverlay(prev => ({ ...prev, [String(note.id)]: null }));
        discardDraft(String(note.id));
        if (String(selectedId) === String(note.id)) { setSelectedId(null); setView('index'); }
        if (onRefresh) onRefresh();
      } catch (err) {
        setError((err && err.message) || t('common.deleteFailed'));
      }
    },
  });

  // Escape order: confirm → editor (with dirty warning) → reader → container
  escapeRef.current = (e) => {
    e.preventDefault();
    if (confirm) { setConfirm(null); return; }
    if (view === 'editor') { leaveEditor(selectedId === 'new' ? 'index' : 'reader'); return; }
    if (view === 'reader') { setView('index'); return; }
    onEscapeBottom?.();
  };

  useEffect(() => {
    if (!active) return undefined;
    const onKey = (e) => {
      if (e.key !== 'Escape') return;
      if (e.defaultPrevented || document.querySelector('.modal-backdrop, [role="dialog"][aria-modal="true"]')) return;
      escapeRef.current(e);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [active]);

  // Focus: into the search input when the workspace becomes visible
  useEffect(() => {
    if (!active) return undefined;
    const t = window.setTimeout(() => { searchRef.current?.focus(); }, 0);
    return () => { window.clearTimeout(t); };
  }, [active]);

  if (!active) return null;

  const rows = sortNotes(searchNotes(effectiveNotes, query), sort);
  const pinnedRows = rows.filter(n => n.pinned);
  const otherRows = rows.filter(n => !n.pinned);
  const selectedNote = selectedId != null ? noteById(selectedId) : null;
  const draft = selectedId != null ? drafts[selectedId] : null;
  const activeConflict = conflict && selectedId != null && String(conflict.id) === String(selectedId) ? conflict : null;

  return (
    <>
      {error && view !== 'editor' && <div className="error" role="alert">{error}</div>}
      {view === 'index' && (
        <NotesIndex
          totalNotes={effectiveNotes.length}
          pinnedRows={pinnedRows}
          rows={otherRows}
          members={members}
          query={query}
          onQueryChange={setQuery}
          sort={sort}
          onSortToggle={() => setSort(s => (s === 'updated' ? 'title' : 'updated'))}
          onOpen={(id) => { setSelectedId(String(id)); setView('reader'); setError(''); }}
          onNew={() => openEditor('new')}
          canCreate={Boolean(adapter?.addNote)}
          onQuickAdd={quickAddNote}
          templates={templates}
          onSelectTemplate={openTemplate}
          onTogglePin={adapter?.editNote ? togglePin : undefined}
          searchRef={searchRef}
        />
      )}
      {view === 'reader' && (
        selectedNote ? (
          <NoteReader
            note={selectedNote}
            members={members}
            onBack={() => setView('index')}
            onEdit={() => openEditor(selectedNote.id)}
            onTogglePin={togglePin}
            onToggleTask={adapter?.editNote ? toggleTask : undefined}
            taskPending={taskPending}
            onDelete={askDelete}
          />
        ) : (
          <div className="empty-state">
            <button type="button" className="btn btn-ghost btn-xs ns-back" onClick={() => setView('index')}>{t('trip.allNotes')}</button>
            <p>{t('trip.noteUnavailable')}</p>
          </div>
        )
      )}
      {view === 'editor' && draft && (
        <NoteEditor
          draft={draft}
          isNew={selectedId === 'new'}
          isDirty={isDirty(selectedId)}
          templates={templates}
          onSelectTemplate={openTemplate}
          onDraftChange={(patch) => {
            if (savingRef.current) return;
            setDrafts(prev => ({
              ...prev,
              [selectedId]: { ...prev[selectedId], ...patch },
            }));
          }}
          saving={saving}
          error={error}
          conflict={activeConflict}
          onLoadLatest={loadLatest}
          onKeepMine={keepMine}
          onSave={saveDraft}
          onCancel={() => leaveEditor(selectedId === 'new' ? 'index' : 'reader')}
        />
      )}
      {confirm && (
        <ConfirmDialog
          title={confirm.title}
          message={confirm.message}
          confirmLabel={confirm.confirmLabel}
          showTrash={Boolean(confirm.showTrash)}
          onConfirm={async () => {
            const action = confirm.action;
            setConfirm(null);
            await action();
          }}
          onClose={() => setConfirm(null)}
        />
      )}
    </>
  );
}

export default NotesWorkspace;