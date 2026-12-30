/**
 * NoteReader — focused document card with interactive checklists, click-to-copy
 * inline code chips, safe http(s) links, headings, quotes, lists, and sticky actions.
 */
import { useState } from 'react';
import { fmtNoteDate } from './dateFormat';
import { displayTitle, countNoteChecklist } from './noteSearch';
import { copyText } from './clipboard';
import { useI18n } from './i18n';
import { PinIcon, CheckSquareIcon, PencilIcon, CopyIcon, CheckIcon, TrashIcon } from './Icons';

/** Only http(s) URLs become links; everything else stays plain text. */
const URL_RE = /(https?:\/\/[^\s<>"']+)/g;
const INLINE_CODE_RE = /(`[^`\n]+`)/g;
const BOLD_RE = /(\*\*[^*\n]+\*\*)/g;

function linkEnd(part) {
  let end = part.length;
  const pairs = { ')': '(', ']': '[', '}': '{' };
  while (end > 0) {
    const last = part[end - 1];
    if (/[.,!?;:]/.test(last)) { end--; continue; }
    const open = pairs[last];
    if (!open) break;
    const url = part.slice(0, end);
    if (url.split(last).length <= url.split(open).length) break;
    end--;
  }
  return end;
}

function renderInline(text, onCopyCode, copyTitle) {
  // First linkify safe http(s) URLs, then render `code` and **bold** spans safely in plain text chunks.
  return String(text || '')
    .split(URL_RE)
    .map((part, i) => {
      if (i % 2 === 1) {
        const end = linkEnd(part);
        const url = part.slice(0, end);
        return [<a key={`u-${i}`} href={url} target="_blank" rel="noopener noreferrer">{url}</a>, part.slice(end)];
      }
      return part.split(INLINE_CODE_RE).map((seg, j) => {
        if (seg.startsWith('`') && seg.endsWith('`') && seg.length > 2) {
          const codeText = seg.slice(1, -1);
          return (
            <code
              key={`c-${i}-${j}`}
              className="ns-md-code"
              role="button"
              tabIndex={0}
              title={copyTitle}
              onClick={() => onCopyCode?.(codeText)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  onCopyCode?.(codeText);
                }
              }}
            >
              {codeText}
            </code>
          );
        }
        return seg.split(BOLD_RE).map((chunk, k) => {
          if (chunk.startsWith('**') && chunk.endsWith('**') && chunk.length > 4) {
            return <strong key={`b-${i}-${j}-${k}`}>{chunk.slice(2, -2)}</strong>;
          }
          return chunk;
        });
      });
    });
}

function renderBody(body, { note, onToggleTask, taskPending, onCopyCode, copyTitle }) {
  const lines = String(body || '').split('\n');
  return lines.map((line, idx) => {
    if (/^\s*---+\s*$/.test(line)) {
      return <hr key={idx} className="ns-md-hr" />;
    }
    const heading = line.match(/^(#{1,3})\s+(.*)$/);
    if (heading) {
      const level = heading[1].length;
      return (
        <div key={idx} className={`ns-md-h ns-md-h${level}`}>
          {renderInline(heading[2], onCopyCode, copyTitle)}
        </div>
      );
    }
    const check = line.match(/^\s*[-*]\s+\[([ xX])\]\s+(.*)$/);
    if (check) {
      const done = check[1].toLowerCase() === 'x';
      return (
        <label key={idx} className={`ns-md-task${done ? ' is-done' : ''}`}>
          <input
            type="checkbox"
            className="ns-md-checkbox"
            checked={done}
            disabled={!onToggleTask || taskPending}
            onChange={() => onToggleTask?.(note, idx)}
          />
          <span className="ns-md-task-text">{renderInline(check[2], onCopyCode, copyTitle)}</span>
        </label>
      );
    }
    const quote = line.match(/^\s*>\s?(.*)$/);
    if (quote) {
      return (
        <blockquote key={idx} className="ns-md-quote">
          {renderInline(quote[1], onCopyCode, copyTitle)}
        </blockquote>
      );
    }
    const ordered = line.match(/^\s*(\d+)\.\s+(.*)$/);
    if (ordered) {
      return (
        <div key={idx} className="ns-md-ol">
          <span className="ns-md-ol-num">{ordered[1]}.</span>
          <span>{renderInline(ordered[2], onCopyCode, copyTitle)}</span>
        </div>
      );
    }
    const bullet = line.match(/^\s*[-•*]\s+(.*)$/);
    if (bullet) {
      return (
        <div key={idx} className="ns-md-bullet">
          <span className="ns-md-dot" aria-hidden="true">•</span>
          <span>{renderInline(bullet[1], onCopyCode, copyTitle)}</span>
        </div>
      );
    }
    if (line.trim() === '') return <div key={idx} className="ns-md-spacer" />;
    return <div key={idx}>{renderInline(line, onCopyCode, copyTitle)}</div>;
  });
}

function NoteReader({ note, members = [], onBack, onEdit, onTogglePin, onToggleTask, taskPending = false, onDelete }) {
  const { t, lang } = useI18n();
  const [copied, setCopied] = useState(false);
  const [codeToast, setCodeToast] = useState('');
  const [copyError, setCopyError] = useState('');

  const copy = async () => {
    const ok = await copyText(note.body || '');
    if (ok) {
      setCopied(true);
      setCopyError('');
      window.setTimeout(() => setCopied(false), 1600);
    } else {
      setCopyError(t('trip.copyFailed'));
    }
  };

  const handleCopyCode = async (value) => {
    const ok = await copyText(value);
    if (ok) {
      setCodeToast(t('trip.codeCopied'));
      setCopyError('');
      window.setTimeout(() => setCodeToast(''), 1400);
    } else {
      setCopyError(t('trip.copyFailed'));
    }
  };

  const authorColor = members.find(m => String(m.id) === String(note.author_member_id))?.color || '#64748b';
  const authorName = note.author_name || '?';
  const authorInitial = authorName.trim().slice(0, 1).toUpperCase() || '?';
  const checklist = countNoteChecklist(note.body);
  const created = fmtNoteDate(note.created_at, lang);
  const edited = note.updated_at && note.updated_at !== note.created_at
    ? t('trip.editedAt', { date: fmtNoteDate(note.updated_at, lang) }) : '';

  return (
    <div className="ns-reader">
      <div className="ns-reader-top">
        <button type="button" className="btn btn-ghost btn-xs ns-back" onClick={onBack}>{t('trip.back')}</button>
        <div className="ns-reader-chips">
          {note.pinned && <span className="ns-pinned-chip inline-icon" style={{ gap: 4 }}><PinIcon size={11} /><span>{t('trip.pinnedBadge')}</span></span>}
          {checklist.total > 0 && (
            <span className={`ns-check-pill${checklist.done === checklist.total ? ' is-complete' : ''}`} style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <CheckSquareIcon size={11} />
              <span>{t('trip.tasksProgress', checklist)}</span>
            </span>
          )}
          {codeToast && <span className="ns-code-toast" role="status">{codeToast}</span>}
        </div>
      </div>

      <article className="ns-reader-card">
        <h2 className="ns-reader-title">{displayTitle(note)}</h2>
        <div className="ns-reader-meta">
          <span className="ns-avatar-sm" style={{ background: authorColor }} aria-hidden="true">{authorInitial}</span>
          <span>{authorName}</span>
          <span aria-hidden="true">·</span>
          <span>{created}</span>
          {edited && (
            <>
              <span aria-hidden="true">·</span>
              <span>{edited}</span>
            </>
          )}
        </div>
        <div className="ns-reader-body">
          {renderBody(note.body, { note, onToggleTask, taskPending, onCopyCode: handleCopyCode, copyTitle: t('trip.copy') })}
        </div>
      </article>

      {copyError && <div className="error" style={{ marginTop: 10 }} role="alert">{copyError}</div>}

      <div className="ns-reader-actions">
        <button type="button" className="btn btn-ghost btn-xs" onClick={onEdit}><PencilIcon size={12} /><span>{t('common.edit')}</span></button>
        <button type="button" className="btn btn-ghost btn-xs" onClick={copy}>
          {copied ? <><CheckIcon size={12} /><span>{t('trip.copied')}</span></> : <><CopyIcon size={12} /><span>{t('trip.copy')}</span></>}
        </button>
        <button type="button" className="btn btn-ghost btn-xs" onClick={() => onTogglePin(note)}>
          <PinIcon size={12} />
          <span>{note.pinned ? t('trip.unpin') : t('trip.pin')}</span>
        </button>
        <span className="ns-flex" />
        <button type="button" className="btn btn-danger-outline btn-xs ns-delete-pill" onClick={() => onDelete(note)}>
          <TrashIcon size={12} />
          <span>{t('common.delete')}</span>
        </button>
      </div>
    </div>
  );
}

export default NoteReader;
