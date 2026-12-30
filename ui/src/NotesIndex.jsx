/**
 * NotesIndex — searchable note cards with unified quick-jot composer and templates.
 * Pinned section first, then All notes; pinned rows are never duplicated.
 */
import { useState, useRef } from 'react';
import { fmtNoteDate } from './dateFormat';
import { displayTitle, extractNotePreview, countNoteChecklist } from './noteSearch';
import { useI18n } from './i18n';
import { PinIcon, CheckSquareIcon, SearchIcon, CloseIcon, ArrowUpDownIcon, FileTextIcon } from './Icons';

function NoteRow({ note, members, onOpen, onTogglePin, t, lang }) {
  const preview = extractNotePreview(note);
  const checklist = countNoteChecklist(note.body);
  const authorColor = members.find(m => String(m.id) === String(note.author_member_id))?.color || '#64748b';
  const authorName = note.author_name || '?';
  const authorInitial = authorName.trim().slice(0, 1).toUpperCase() || '?';

  return (
    <div className={`ns-card-item${note.pinned ? ' is-pinned' : ''}`}>
      <button
        type="button"
        className={`ns-row${note.pinned ? ' pinned' : ''}${onTogglePin ? ' has-pin-btn' : ''}`}
        onClick={() => onOpen(note.id)}
      >
        <span className="ns-row-head">
          <span className="ns-row-title">{displayTitle(note)}</span>
          {note.pinned && !onTogglePin && <span className="ns-pin-flag" aria-hidden="true" style={{ display: 'inline-flex', alignItems: 'center' }}><PinIcon size={12} /></span>}
        </span>
        {preview && <span className="ns-row-preview">{preview}</span>}
        <span className="ns-row-meta">
          <span className="ns-avatar-sm" style={{ background: authorColor }} aria-hidden="true">{authorInitial}</span>
          <span>{authorName}</span>
          <span aria-hidden="true">·</span>
          <span>{fmtNoteDate(note.updated_at || note.created_at, lang)}</span>
          {checklist.total > 0 && (
            <span className={`ns-check-pill${checklist.done === checklist.total ? ' is-complete' : ''}`} style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <CheckSquareIcon size={11} />
              <span>{t('trip.tasksProgress', checklist)}</span>
            </span>
          )}
        </span>
      </button>
      {onTogglePin && (
        <button
          type="button"
          className={`ns-card-pin${note.pinned ? ' active' : ''}`}
          aria-label={note.pinned ? t('trip.unpinNote') : t('trip.pinNote')}
          title={note.pinned ? t('trip.unpinNote') : t('trip.pinNote')}
          onClick={() => onTogglePin(note)}
        >
          <PinIcon size={13} />
        </button>
      )}
    </div>
  );
}

function NotesIndex({
  totalNotes,
  pinnedRows,
  rows,
  members = [],
  query,
  onQueryChange,
  sort,
  onSortToggle,
  onOpen,
  onNew,
  canCreate = false,
  onQuickAdd,
  templates = [],
  onSelectTemplate,
  onTogglePin,
  searchRef,
}) {
  const { t, lang } = useI18n();
  const [quickText, setQuickText] = useState('');
  const [quickSaving, setQuickSaving] = useState(false);
  const [quickError, setQuickError] = useState('');
  const quickRef = useRef(null);

  const matchCount = pinnedRows.length + rows.length;

  const autoGrowQuick = (el) => {
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = Math.min(140, Math.max(36, el.scrollHeight)) + 'px';
  };

  const submitQuickJot = async (ev) => {
    if (ev) ev.preventDefault();
    const text = quickText.trim();
    if (!text || !onQuickAdd || quickSaving) return;
    setQuickSaving(true);
    setQuickError('');
    try {
      await onQuickAdd(text);
      setQuickText('');
      if (quickRef.current) quickRef.current.style.height = '';
    } catch (err) {
      setQuickError(err?.message || t('trip.statusSaveFailed'));
    } finally {
      setQuickSaving(false);
    }
  };

  return (
    <div className="ns-index">
      {canCreate && onQuickAdd && (
        <div className="ns-quick-card">
          {quickError && <div className="error" style={{ margin: '0 0 8px' }} role="alert">{quickError}</div>}
          <form className="ns-quick-form" onSubmit={submitQuickJot}>
            <textarea
              ref={quickRef}
              className="form-input ns-quick-input"
              rows={1}
              maxLength={4000}
              placeholder={t('trip.quickNotePlaceholder')}
              aria-label={t('trip.quickNotePlaceholder')}
              disabled={quickSaving}
              value={quickText}
              onChange={(e) => { setQuickText(e.target.value); autoGrowQuick(e.target); }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent?.isComposing) {
                  e.preventDefault();
                  submitQuickJot();
                }
              }}
            />
            <button
              type="submit"
              className="btn btn-primary btn-xs ns-quick-submit"
              disabled={quickSaving || !quickText.trim()}
            >
              {quickSaving ? t('common.saving') : t('trip.addNoteBtn')}
            </button>
          </form>
          {templates.length > 0 && (
            <div className="ns-template-row">
              <span className="ns-template-label">{t('trip.templatesLabel')}</span>
              {templates.map(tpl => (
                <button
                  key={tpl.key}
                  type="button"
                  className="ns-template-chip"
                  disabled={quickSaving}
                  onClick={() => onSelectTemplate?.(tpl)}
                >
                  {tpl.label}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      <div className="ns-index-top">
        <div className="ns-search-wrap">
          <span className="ns-search-icon" aria-hidden="true"><SearchIcon size={14} /></span>
          <input
            ref={searchRef}
            className="form-input ns-search"
            type="search"
            placeholder={t('trip.searchNotes')}
            aria-label={t('trip.searchNotes')}
            value={query}
            onChange={e => onQueryChange(e.target.value)}
          />
          {query && (
            <button
              type="button"
              className="ns-search-clear"
              aria-label={t('trip.clearSearch')}
              onClick={() => { onQueryChange(''); searchRef?.current?.focus?.(); }}
            >
              <CloseIcon size={12} />
            </button>
          )}
        </div>
        <button
          type="button"
          className="btn btn-ghost btn-xs ns-sort-toggle"
          onClick={onSortToggle}
          title={t('trip.sortToggleTitle')}
        >
          <ArrowUpDownIcon size={12} />
          <span>{sort === 'updated' ? t('trip.sortUpdated') : t('trip.sortTitle')}</span>
        </button>
        <button type="button" className="btn btn-primary btn-xs ns-new-btn" onClick={onNew}>{t('trip.newNote')}</button>
      </div>

      {totalNotes === 0 ? (
        <div className="empty-state" style={{ padding: '28px 0' }}>
          <span className="icon-badge is-round is-slate"><FileTextIcon size={20} /></span>
          <p>{t('trip.noNotes')}</p>
          <p style={{ fontSize: '0.82rem' }}>{t('trip.noNotesSub')}</p>
        </div>
      ) : matchCount === 0 ? (
        <div className="empty-state" style={{ padding: '28px 0' }}>
          <span className="icon-badge is-round is-slate"><SearchIcon size={20} /></span>
          <p>{t('trip.noMatchingNotes')}</p>
          <button type="button" className="btn btn-ghost btn-xs" style={{ marginTop: 8 }} onClick={() => onQueryChange('')}>
            {t('trip.clearSearch')}
          </button>
        </div>
      ) : (
        <>
          {pinnedRows.length > 0 && (
            <>
              <div className="ns-section-label">{t('trip.pinnedSection')}</div>
              {pinnedRows.map(n => (
                <NoteRow key={n.id} note={n} members={members} onOpen={onOpen} onTogglePin={onTogglePin} t={t} lang={lang} />
              ))}
            </>
          )}
          {rows.length > 0 && (
            <>
              {pinnedRows.length > 0 && <div className="ns-section-label">{t('trip.allNotesSection')}</div>}
              {rows.map(n => (
                <NoteRow key={n.id} note={n} members={members} onOpen={onOpen} onTogglePin={onTogglePin} t={t} lang={lang} />
              ))}
            </>
          )}
        </>
      )}
    </div>
  );
}

export default NotesIndex;
