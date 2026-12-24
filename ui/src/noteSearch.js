/**
 * Pure note filter/sort/title helpers for the notes index (Proposal D1).
 * No React, no I/O — deterministic so rows never jump between renders.
 */
import { parseNoteDate } from './dateFormat.js';

/** Strip common markdown prefixes and inline emphasis/code delimiters for clean previews. */
export function stripNoteMarkdown(line) {
  return String(line || '')
    .replace(/^\s*#{1,3}\s+/, '')
    .replace(/^\s*[-*]\s+\[[ xX]\]\s+/, '')
    .replace(/^\s*[-•*]\s+/, '')
    .replace(/^\s*\d+\.\s+/, '')
    .replace(/^\s*>\s?/, '')
    .replace(/\*\*([^*\n]+)\*\*/g, '$1')
    .replace(/`([^`\n]+)`/g, '$1')
    .trim();
}

/** Display title: explicit title, else first non-empty body line (~60 chars), else 'Untitled note'. */
export function displayTitle(note) {
  const title = String(note?.title || '').trim();
  if (title) return title;
  const firstLine = String(note?.body || '')
    .split('\n')
    .map(l => l.trim())
    .find(l => l.length > 0) || '';
  if (!firstLine) return 'Untitled note';
  const cleaned = stripNoteMarkdown(firstLine) || firstLine;
  const clipped = cleaned.length > 60 ? cleaned.slice(0, 60).trimEnd() + '…' : cleaned;
  return clipped || 'Untitled note';
}

/**
 * Clean multi-line preview snippet (up to 2 content lines joined with ' · ').
 * Skips line 1 when the note is untitled so it doesn't repeat displayTitle().
 */
export function extractNotePreview(note) {
  const contentLines = String(note?.body || '')
    .split('\n')
    .map(l => l.trim())
    .filter(l => l.length > 0 && !/^---+$/.test(l))
    .map(stripNoteMarkdown)
    .filter(Boolean);
  const start = String(note?.title || '').trim() ? 0 : 1;
  return contentLines.slice(start, start + 2).join(' · ');
}

const CHECKLIST_LINE_RE = /^\s*[-*]\s+\[([ xX])\]\s+/;
const TASK_TOGGLE_RE = /^(\s*[-*]\s+\[)([ xX])(\]\s+.*)$/;

/** Count markdown task checklist items (`- [ ]` / `- [x]`) in a note body. */
export function countNoteChecklist(body) {
  let total = 0;
  let done = 0;
  for (const line of String(body || '').split('\n')) {
    const m = line.match(CHECKLIST_LINE_RE);
    if (!m) continue;
    total += 1;
    if (m[1].toLowerCase() === 'x') done += 1;
  }
  return { total, done };
}

/** Toggle a single checklist line by 0-based index, returning the updated body or null. */
export function toggleNoteTaskLine(body, lineIndex) {
  const lines = String(body || '').split('\n');
  if (lineIndex < 0 || lineIndex >= lines.length) return null;
  const m = lines[lineIndex].match(TASK_TOGGLE_RE);
  if (!m) return null;
  const nextMark = m[2].toLowerCase() === 'x' ? ' ' : 'x';
  lines[lineIndex] = `${m[1]}${nextMark}${m[3]}`;
  return lines.join('\n');
}

/**
 * Case-insensitive search over title OR body; every whitespace-separated
 * query word must match somewhere in the combined title+body text.
 */
export function searchNotes(notes, query) {
  const list = Array.isArray(notes) ? notes : [];
  const q = String(query || '').trim().toLowerCase();
  if (!q) return list.slice();
  const words = q.split(/\s+/);
  return list.filter(n => {
    const hay = `${n.title || ''}\n${n.body || ''}`.toLowerCase();
    return words.every(w => hay.includes(w));
  });
}

const idString = (n) => (n?.id == null ? '' : String(n.id));
const idRank = (s) => {
  const v = Number(s);
  return Number.isFinite(v) ? v : 0;
};
/** Stable tie-break by ID so equal-valued rows never reorder. */
const byId = (a, b) =>
  (idRank(idString(a)) - idRank(idString(b))) ||
  (idString(a) < idString(b) ? -1 : idString(a) > idString(b) ? 1 : 0);

/**
 * Sort notes. Modes:
 *   - 'updated' (default): newest updated_at/created_at first
 *   - 'title': case-insensitive localeCompare on the display title
 * Both use the stable ID tie-break.
 */
export function sortNotes(notes, mode = 'updated') {
  const arr = (Array.isArray(notes) ? notes : []).slice();
  if (mode === 'title') {
    arr.sort((a, b) =>
      displayTitle(a).localeCompare(displayTitle(b), undefined, { sensitivity: 'base' }) ||
      byId(a, b));
    return arr;
  }
  const ts = (n) => {
    const d = parseNoteDate(n?.updated_at || n?.created_at);
    return d ? d.getTime() : 0;
  };
  arr.sort((a, b) => (ts(b) - ts(a)) || byId(a, b));
  return arr;
}