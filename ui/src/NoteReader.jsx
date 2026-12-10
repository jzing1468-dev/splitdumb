/**
 * NoteReader — one focused note (Proposal D2).
 * Title as heading, preserved line breaks, safe http(s) links, secondary
 * metadata, and actions that stay reachable while the body scrolls.
 *
 * Props:
 *   - note: { id, title, body, pinned, author_name, created_at, updated_at }
 *   - onBack, onEdit, onTogglePin(note), onDelete(note)
 */
import { useState } from 'react';
import { fmtNoteDate } from './dateFormat';
import { displayTitle } from './noteSearch';
import { copyText } from './clipboard';
import { useI18n } from './i18n';

/** Only http(s) URLs become links; everything else stays plain text. */
const URL_RE = /(https?:\/\/[^\s<>"']+)/g;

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

function renderInline(text) {
  // First linkify safe http(s) URLs, then render **bold** spans safely in plain text chunks.
  return String(text || '')
    .split(URL_RE)
    .map((part, i) => {
      if (i % 2 === 1) {
        const end = linkEnd(part);
        const url = part.slice(0, end);
        return [<a key={`u-${i}`} href={url} target="_blank" rel="noopener noreferrer">{url}</a>, part.slice(end)];
      }
      return part.split(/(\*\*[^*]+\*\*)/g).map((seg, j) => {
        if (seg.startsWith('**') && seg.endsWith('**') && seg.length > 4) {
          return <strong key={`b-${i}-${j}`}>{seg.slice(2, -2)}</strong>;
        }
        return seg;
      });
    });
}

function renderBody(body) {
  const lines = String(body || '').split('\n');
  return lines.map((line, idx) => {
    const heading = line.match(/^#{1,3}\s+(.*)$/);
    if (heading) {
      return (
        <div key={idx} style={{ fontWeight: 700, fontSize: '0.96rem', marginTop: idx > 0 ? 10 : 0, marginBottom: 4, color: 'var(--text)' }}>
          {renderInline(heading[1])}
        </div>
      );
    }
    const check = line.match(/^\s*[-*]\s+\[([ xX])\]\s+(.*)$/);
    if (check) {
      const done = check[1].toLowerCase() === 'x';
      return (
        <div key={idx} style={{ display: 'flex', alignItems: 'flex-start', gap: 6, margin: '3px 0', textDecoration: done ? 'line-through' : 'none', opacity: done ? 0.65 : 1 }}>
          <span>{done ? '☑' : '☐'}</span>
          <span>{renderInline(check[2])}</span>
        </div>
      );
    }
    const bullet = line.match(/^\s*[-•]\s+(.*)$/);
    if (bullet) {
      return (
        <div key={idx} style={{ display: 'flex', alignItems: 'flex-start', gap: 6, margin: '2px 0', paddingLeft: 4 }}>
          <span>•</span>
          <span>{renderInline(bullet[1])}</span>
        </div>
      );
    }
    if (line.trim() === '') return <div key={idx} style={{ height: 8 }} />;
    return <div key={idx}>{renderInline(line)}</div>;
  });
}

function NoteReader({ note, onBack, onEdit, onTogglePin, onDelete }) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState('');

  const copy = async () => {
    const ok = await copyText(note.body || '');
    if (ok) {
      setCopied(true);
      setCopyError('');
      window.setTimeout(() => setCopied(false), 1600);
    } else {
      setCopyError('Copy failed — select the text and copy manually.');
    }
  };

  const created = fmtNoteDate(note.created_at);
  const edited = note.updated_at && note.updated_at !== note.created_at
    ? ` · Edited ${fmtNoteDate(note.updated_at)}` : '';

  return (
    <div className="ns-reader">
      <button type="button" className="btn btn-ghost btn-xs ns-back" onClick={onBack}>{t('trip.back')}</button>
      <h2 className="ns-reader-title">
        {displayTitle(note)}{note.pinned && <span className="ns-pin-flag">📌</span>}
      </h2>
      <div className="ns-reader-meta">
        {note.author_name || '?'} · {created}{edited}
      </div>
      <div className="ns-reader-body">{renderBody(note.body)}</div>
      {copyError && <div className="error" role="alert">{copyError}</div>}
      <div className="ns-reader-actions">
        <button type="button" className="btn btn-ghost btn-xs" onClick={onEdit}>✏️ {t('common.edit')}</button>
        <button type="button" className="btn btn-ghost btn-xs" onClick={copy}>
          {copied ? t('trip.copied') : `📋 ${t('trip.copy')}`}
        </button>
        <button type="button" className="btn btn-ghost btn-xs" onClick={() => onTogglePin(note)}>
          {note.pinned ? `📌 ${t('trip.unpin')}` : `📌 ${t('trip.pin')}`}
        </button>
        <span className="ns-flex" />
        <button type="button" className="btn btn-danger-outline btn-xs" onClick={() => onDelete(note)}>🗑 {t('common.delete')}</button>
      </div>
    </div>
  );
}

export default NoteReader;