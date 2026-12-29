/**
 * NoteEditor — unified modern note editor with formatting toolbar, starter
 * templates on blank new notes, smart Enter list/checklist continuation,
 * Ctrl/Cmd+S save, Ctrl/Cmd+B bold, and sticky Save/Cancel bar.
 */
import { useRef, useEffect } from 'react';
import { useI18n } from './i18n';
import { CheckSquareIcon } from './Icons';

const MAX_BODY = 4000;

function NoteEditor({
  draft,
  onDraftChange,
  isNew = false,
  isDirty = true,
  templates = [],
  onSelectTemplate,
  saving,
  error,
  conflict,
  onLoadLatest,
  onKeepMine,
  onSave,
  onCancel,
}) {
  const { t } = useI18n();
  const bodyRef = useRef(null);

  // Auto-grow: size to existing content, generous minimum
  const autoGrow = (el) => {
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = Math.max(120, el.scrollHeight) + 'px';
  };
  useEffect(() => { autoGrow(bodyRef.current); }, [draft?.body]);

  const applyEdit = (nextBody, nextStart, nextEnd = nextStart) => {
    if (saving || nextBody.length > MAX_BODY) return;
    onDraftChange({ body: nextBody });
    window.requestAnimationFrame(() => {
      const el = bodyRef.current;
      if (!el) return;
      el.focus();
      try { el.setSelectionRange(nextStart, nextEnd); } catch {}
      autoGrow(el);
    });
  };

  const wrapSelection = (before, after = before) => {
    const el = bodyRef.current;
    const text = draft.body || '';
    const start = el ? el.selectionStart : text.length;
    const end = el ? el.selectionEnd : text.length;
    const selected = text.slice(start, end);
    const next = text.slice(0, start) + before + selected + after + text.slice(end);
    if (selected.length > 0) {
      applyEdit(next, start + before.length, end + before.length);
    } else {
      applyEdit(next, start + before.length);
    }
  };

  const toggleLinePrefix = (mode) => {
    const el = bodyRef.current;
    const text = draft.body || '';
    const start = el ? el.selectionStart : text.length;
    const end = el ? el.selectionEnd : text.length;
    const blockStart = text.lastIndexOf('\n', Math.max(0, start - 1)) + 1;
    const nlAfter = text.indexOf('\n', end);
    const blockEnd = nlAfter === -1 ? text.length : nlAfter;
    const lines = text.slice(blockStart, blockEnd).split('\n');

    const transformed = lines.map((line) => {
      if (mode === 'checklist') {
        if (/^\s*[-*]\s+\[[ xX]\]\s+/.test(line)) return line.replace(/^(\s*)[-*]\s+\[[ xX]\]\s+/, '$1');
        if (/^\s*[-•*]\s+/.test(line)) return line.replace(/^(\s*)[-*•]\s+/, '$1- [ ] ');
        return `- [ ] ${line}`;
      }
      if (mode === 'heading') {
        if (/^#{1,3}\s+/.test(line)) return line.replace(/^#{1,3}\s+/, '');
        return `## ${line}`;
      }
      if (mode === 'bullet') {
        if (/^\s*[-•*]\s+(?!\[[ xX]\])/.test(line)) return line.replace(/^(\s*)[-*•]\s+/, '$1');
        if (/^\s*[-*]\s+\[[ xX]\]\s+/.test(line)) return line.replace(/^(\s*)[-*]\s+\[[ xX]\]\s+/, '$1- ');
        return `- ${line}`;
      }
      return line;
    });

    const replacement = transformed.join('\n');
    const next = text.slice(0, blockStart) + replacement + text.slice(blockEnd);
    const delta = replacement.length - (blockEnd - blockStart);
    applyEdit(next, Math.max(blockStart, end + delta));
  };

  const onKeyDown = (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      if (!saving) onSave();
      return;
    }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'b' && document.activeElement === bodyRef.current) {
      e.preventDefault();
      wrapSelection('**');
    }
  };

  const onBodyKeyDown = (e) => {
    if (e.key !== 'Enter' || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey || e.nativeEvent?.isComposing) return;
    const el = bodyRef.current;
    if (!el || el.selectionStart !== el.selectionEnd) return;
    const pos = el.selectionStart;
    const text = draft.body || '';
    const lineStart = text.lastIndexOf('\n', Math.max(0, pos - 1)) + 1;
    const nlAfter = text.indexOf('\n', pos);
    const lineEnd = nlAfter === -1 ? text.length : nlAfter;
    const fullLine = text.slice(lineStart, lineEnd);
    const beforeCursor = text.slice(lineStart, pos);

    // Exit list/checklist cleanly when pressing Enter on an empty marker line
    if (/^\s*(?:[-*]\s+\[[ xX]\]|[-•*]|\d+\.)\s*$/.test(fullLine)) {
      e.preventDefault();
      const next = text.slice(0, lineStart) + text.slice(lineEnd);
      applyEdit(next, lineStart);
      return;
    }

    const checkMatch = beforeCursor.match(/^(\s*[-*]\s+)\[[ xX]\]\s+.+/);
    if (checkMatch) {
      e.preventDefault();
      const insert = `\n${checkMatch[1]}[ ] `;
      applyEdit(text.slice(0, pos) + insert + text.slice(pos), pos + insert.length);
      return;
    }

    const bulletMatch = beforeCursor.match(/^(\s*[-•*]\s+).+/);
    if (bulletMatch) {
      e.preventDefault();
      const insert = `\n${bulletMatch[1]}`;
      applyEdit(text.slice(0, pos) + insert + text.slice(pos), pos + insert.length);
      return;
    }

    const numMatch = beforeCursor.match(/^(\s*)(\d+)(\.\s+).+/);
    if (numMatch) {
      e.preventDefault();
      const insert = `\n${numMatch[1]}${Number(numMatch[2]) + 1}${numMatch[3]}`;
      applyEdit(text.slice(0, pos) + insert + text.slice(pos), pos + insert.length);
    }
  };

  const status = saving ? t('trip.statusSaving')
    : error ? t('trip.statusSaveFailed')
    : isDirty ? t('trip.statusUnsaved')
    : '';

  const showTemplates = isNew && !(draft.title || '').trim() && !(draft.body || '').trim() && templates.length > 0 && onSelectTemplate;

  return (
    <div className="ns-editor" onKeyDown={onKeyDown}>
      {conflict && (
        <div className="ns-conflict" role="alert">
          {t('trip.conflictNotice')}
          <div className="ns-conflict-actions">
            <button type="button" className="btn btn-ghost btn-xs" disabled={saving} onClick={onLoadLatest}>{t('trip.loadLatest')}</button>
            <button type="button" className="btn btn-ghost btn-xs" disabled={saving} onClick={onKeepMine}>{t('trip.keepMine')}</button>
          </div>
        </div>
      )}

      {showTemplates && (
        <div className="ns-editor-templates">
          <span className="ns-template-label">{t('trip.templatesLabel')}</span>
          {templates.map(tpl => (
            <button
              key={tpl.key}
              type="button"
              className="ns-template-chip"
              disabled={saving}
              onClick={() => onSelectTemplate(tpl)}
            >
              {tpl.label}
            </button>
          ))}
        </div>
      )}

      <div className="ns-editor-card">
        <label className="ns-field-label" htmlFor="ns-editor-title">{t('trip.titleLabel')}</label>
        <input
          id="ns-editor-title"
          className="form-input ns-title-input"
          type="text"
          maxLength={100}
          placeholder={t('trip.titlePlaceholder')}
          disabled={saving}
          value={draft.title}
          onChange={e => onDraftChange({ title: e.target.value })}
        />

        <div className="ns-format-bar" role="toolbar" aria-label={t('trip.bodyLabel')}>
          <button type="button" className="ns-format-btn" disabled={saving} title={t('trip.fmtChecklist')} aria-label={t('trip.fmtChecklist')}
            onMouseDown={e => e.preventDefault()} onClick={() => toggleLinePrefix('checklist')}>
            <CheckSquareIcon size={13} /> <span>{t('trip.fmtChecklist')}</span>
          </button>
          <button type="button" className="ns-format-btn" disabled={saving} title={t('trip.fmtHeading')} aria-label={t('trip.fmtHeading')}
            onMouseDown={e => e.preventDefault()} onClick={() => toggleLinePrefix('heading')}>
            <strong>H</strong> <span>{t('trip.fmtHeading')}</span>
          </button>
          <button type="button" className="ns-format-btn" disabled={saving} title={t('trip.fmtBold')} aria-label={t('trip.fmtBold')}
            onMouseDown={e => e.preventDefault()} onClick={() => wrapSelection('**')}>
            <strong>B</strong> <span>{t('trip.fmtBold')}</span>
          </button>
          <button type="button" className="ns-format-btn" disabled={saving} title={t('trip.fmtBullet')} aria-label={t('trip.fmtBullet')}
            onMouseDown={e => e.preventDefault()} onClick={() => toggleLinePrefix('bullet')}>
            • <span>{t('trip.fmtBullet')}</span>
          </button>
          <button type="button" className="ns-format-btn" disabled={saving} title={t('trip.fmtCode')} aria-label={t('trip.fmtCode')}
            onMouseDown={e => e.preventDefault()} onClick={() => wrapSelection('`')}>
            <code>{'<>'}</code> <span>{t('trip.fmtCode')}</span>
          </button>
        </div>

        <div className="ns-body-label-row">
          <label className="ns-field-label" htmlFor="ns-editor-body" style={{ margin: 0 }}>{t('trip.bodyLabel')}</label>
          <span className="ns-count">{draft.body.length}/{MAX_BODY}</span>
        </div>
        <textarea
          id="ns-editor-body"
          ref={bodyRef}
          className="form-input ns-body-input"
          maxLength={MAX_BODY}
          rows={5}
          placeholder={t('trip.bodyPlaceholder')}
          disabled={saving}
          value={draft.body}
          onKeyDown={onBodyKeyDown}
          onChange={e => { onDraftChange({ body: e.target.value }); autoGrow(e.target); }}
        />
      </div>

      {error && <div className="error" role="alert">{error}</div>}
      <div className="ns-sticky-actions">
        <span className="ns-sticky-status" aria-live="polite">{status}</span>
        <button type="button" className="btn btn-ghost btn-xs" disabled={saving} onClick={onCancel}>{t('common.cancel')}</button>
        <button
          type="button"
          className="btn btn-primary btn-xs"
          disabled={saving || !(draft.body || '').trim()}
          onClick={onSave}
        >
          {saving ? t('common.saving') : t('trip.saveNote')}
        </button>
      </div>
    </div>
  );
}

export default NoteEditor;
