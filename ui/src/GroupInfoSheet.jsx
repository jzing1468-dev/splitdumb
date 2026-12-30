/**
 * GroupInfoSheet — side sheet for the non-financial group utilities
 * (Releases 1–3): Stay · Arrivals · Lists · Notes.
 *
 * Sheet chrome only (scrim + ns-sheet + section nav pills); each section's
 * content lives in its own component (StayView / TravelPlansView / ListsView)
 * and the Notes section embeds NotesWorkspace. The sheet stays mounted while
 * closed (hidden) so the notes workspace keeps view state and unsaved drafts.
 *
 * Info data: the `info` prop (Group.jsx fetchInfo / GET /groups/:code/info) is
 * mirrored into local state; every section mutation reconciles the returned
 * record into that local state (same overlay idea as notes) AND calls
 * onRefreshInfo to refetch. Datetimes are local wall-clock strings, displayed
 * as typed — never converted between timezones.
 *
 * Escape order: sheet confirm → (Notes section: NotesWorkspace's own cascade,
 * landing back on Stay) → section nav back to Stay → close the sheet.
 *
 * Props:
 *   - open, onClose: sheet visibility
 *   - info: { stay, travel_plans, lists, counts } | null; loading/error for it
 *   - notes, members, actor, adapter, onRefresh: passed to NotesWorkspace
 *   - onRefreshInfo: () => void (refetch info after mutations)
 */
import { useState, useEffect, useRef } from 'react';
import ConfirmDialog from './ConfirmDialog';
import NotesWorkspace from './NotesWorkspace';
import StayView from './StayView';
import TravelPlansView from './TravelPlansView';
import ListsView from './ListsView';
import { useI18n } from './i18n';
import { CheckIcon, AlertTriangleIcon, CloseIcon } from './Icons';

const SECTION_KEYS = [
  { key: 'notes', labelKey: 'trip.notes' },
  { key: 'stay', labelKey: 'trip.stay' },
  { key: 'lists', labelKey: 'trip.lists' },
  { key: 'arrivals', labelKey: 'trip.arrivals' },
];

const STAY_CONTENT_KEYS = [
  'title', 'address', 'listing_url', 'checkin_at', 'checkout_at',
  'instructions', 'parking', 'wifi', 'contact_name', 'contact_phone',
];

export function isStayFilled(data) {
  if (!data) return false;
  if (data.stay && typeof data.stay === 'object') {
    return STAY_CONTENT_KEYS.some((k) => {
      const v = data.stay[k];
      return v != null && String(v).trim() !== '';
    });
  }
  if (data.stay === null && 'stay' in data) return false;
  return Boolean(data.counts?.stay);
}

function GroupInfoSheet({ open, onClose, info, loading, error, notes = [], members = [], actor, adapter, onRefresh, onRefreshInfo, inline = false, onLogExpense }) {
  const { t } = useI18n();
  const [section, setSection] = useState(inline ? 'notes' : 'stay');
  const [localInfo, setLocalInfo] = useState(null);
  const [confirmState, setConfirmState] = useState(null);
  const [liveNoteCount, setLiveNoteCount] = useState(null);

  const navRef = useRef(null);
  const openerRef = useRef(null);
  const workspaceRef = useRef(null);

  // Mirror fetched info into local state; sections then patch it with the
  // records returned by their own mutations until the next refetch lands.
  useEffect(() => {
    if (info !== null && info !== undefined) queueMicrotask(() => setLocalInfo(info));
  }, [info]);

  const data = localInfo ?? (info ?? null);
  const infoError = localInfo || info ? '' : (error || '');

  const noteCount = liveNoteCount ?? (Array.isArray(notes) ? notes.length : (data?.counts?.notes || 0));
  const stayFilled = isStayFilled(data);
  const listCount = Array.isArray(data?.lists) ? data.lists.length : (data?.counts?.lists || 0);
  const arrivalCount = Array.isArray(data?.travel_plans) ? data.travel_plans.length : (data?.counts?.travel_plans || 0);
  const memberCount = Array.isArray(members) ? members.length : 0;

  const getSectionBadge = (key) => {
    if (key === 'notes') return noteCount > 0 ? { text: String(noteCount), tone: 'count' } : null;
    if (key === 'stay') return stayFilled ? { icon: 'check', tone: 'filled', title: t('trip.stayFilled') } : null;
    if (key === 'lists') return listCount > 0 ? { text: String(listCount), tone: 'count' } : null;
    if (key === 'arrivals') {
      if (arrivalCount <= 0) return null;
      return {
        text: memberCount > 0 ? `${arrivalCount}/${memberCount}` : String(arrivalCount),
        tone: memberCount > 0 && arrivalCount >= memberCount ? 'filled' : 'count',
      };
    }
    return null;
  };

  // Styled confirm shared by the section views (destructive actions)
  const askConfirm = (title, message, action, confirmLabel = t('common.confirm'), opts = {}) =>
    setConfirmState({
      title,
      message,
      action,
      confirmLabel,
      destructive: opts.destructive !== undefined ? opts.destructive : true,
      showTrash: Boolean(opts.showTrash),
    });

  // Explicit close (✕ / scrim): Notes owns its dirty check via the ref.
  // Stay/Arrivals/Lists editors do NOT warn on sheet close (documented
  // simplification — they warn on their own Cancel button instead).
  const requestCloseSheet = () => {
    if (section === 'notes') { workspaceRef.current?.requestClose(); return; }
    setConfirmState(null);
    onClose?.();
  };

  // Escape: sheet confirm → notes section (workspace cascade) → back to Stay → close
  const escapeRef = useRef(() => {});
  escapeRef.current = (e) => {
    e.preventDefault();
    if (confirmState) { setConfirmState(null); return; }
    if (section === 'notes') return; // NotesWorkspace handles Escape while active
    if (section !== 'stay') { setSection('stay'); return; }
    setConfirmState(null);
    onClose?.();
  };

  useEffect(() => {
    if (!open || inline) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') escapeRef.current(e); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, inline]);

  // Focus: into the section nav on open, back to the opener on close (sheet mode only)
  useEffect(() => {
    if (!open || inline) return undefined;
    if (!openerRef.current && document.activeElement instanceof HTMLElement) {
      openerRef.current = document.activeElement;
    }
    const t = window.setTimeout(() => { navRef.current?.focus(); }, 0);
    return () => {
      window.clearTimeout(t);
      openerRef.current?.focus?.();
      openerRef.current = null;
    };
  }, [open, inline]);

  const noDataYet = data == null;
  const showSkeleton = open && section !== 'notes' && noDataYet && loading && !infoError;
  const showLoadError = open && section !== 'notes' && noDataYet && infoError;

  const innerBody = (
    <>
      {showSkeleton && (
        <div className="ns-skeleton-block" aria-label="Loading group info">
          <div className="skeleton skeleton-line w-60" style={{ height: 20 }} />
          <div className="skeleton skeleton-line w-40" style={{ height: 14 }} />
          <div className="skeleton skeleton-line w-80" style={{ height: 14 }} />
        </div>
      )}
      {showLoadError && (
        <div className="empty-state">
          <span className="icon-badge is-round is-amber"><AlertTriangleIcon size={20} /></span>
          <p role="alert">{infoError}</p>
          <button type="button" className="btn btn-ghost btn-xs" style={{ marginTop: 8 }} onClick={() => { onRefreshInfo?.(); }}>
            {t('trip.retry')}
          </button>
        </div>
      )}
      {!noDataYet && (
        <>
          <div hidden={section !== 'stay'}>
            <StayView info={data} adapter={adapter} onInfoPatch={setLocalInfo} onRefreshInfo={onRefreshInfo} askConfirm={askConfirm} />
          </div>
          <div hidden={section !== 'arrivals'}>
            <TravelPlansView info={data} members={members} adapter={adapter} onInfoPatch={setLocalInfo} onRefreshInfo={onRefreshInfo} askConfirm={askConfirm} />
          </div>
          <div hidden={section !== 'lists'}>
            <ListsView info={data} members={members} adapter={adapter} onInfoPatch={setLocalInfo} onRefreshInfo={onRefreshInfo} askConfirm={askConfirm} onLogExpense={onLogExpense} />
          </div>
        </>
      )}
      <NotesWorkspace
        ref={workspaceRef}
        active={Boolean(open) && section === 'notes'}
        notes={notes}
        members={members}
        actor={actor}
        adapter={adapter}
        onRefresh={onRefresh}
        onCountChange={setLiveNoteCount}
        onEscapeBottom={inline ? undefined : () => setSection('stay')}
        onCloseRequest={onClose}
      />
      {confirmState && (
        <ConfirmDialog
          title={confirmState.title}
          message={confirmState.message}
          confirmLabel={confirmState.confirmLabel}
          destructive={confirmState.destructive !== false}
          showTrash={Boolean(confirmState.showTrash)}
          onConfirm={async () => {
            const action = confirmState.action;
            setConfirmState(null);
            await action();
          }}
          onClose={() => setConfirmState(null)}
        />
      )}
    </>
  );

  if (inline) {
    return (
      <div className="shell-inline-trip" hidden={!open}>
        <div className="shell-subnav" role="tablist" aria-label="Trip sections">
          {SECTION_KEYS.map(s => {
            const label = t(s.labelKey);
            const badge = getSectionBadge(s.key);
            return (
              <button
                key={s.key}
                type="button"
                role="tab"
                aria-label={label}
                aria-selected={section === s.key}
                className={`shell-subnav-btn${section === s.key ? ' active' : ''}`}
                onClick={() => setSection(s.key)}
              >
                <span className="shell-subnav-label">{label}</span>
                {badge && (
                  <span
                    className={`shell-subnav-badge is-${badge.tone}`}
                    data-subnav-badge={s.key}
                    title={badge.title || undefined}
                  >
                    {badge.icon === 'check' ? <CheckIcon size={11} /> : badge.text}
                  </span>
                )}
              </button>
            );
          })}
        </div>
        {innerBody}
      </div>
    );
  }

  return (
    <>
      {open && <div className="ns-scrim" onClick={requestCloseSheet} />}
      <div className="ns-sheet ns-sheet-wide" role="dialog" aria-label="Group info" hidden={!open}>
        <div className="ns-sheet-head">
          <nav className="ns-nav" aria-label="Group info sections">
            {SECTION_KEYS.map(s => {
              const label = t(s.labelKey);
              const badge = getSectionBadge(s.key);
              return (
                <button
                  key={s.key}
                  ref={s.key === 'stay' ? navRef : undefined}
                  type="button"
                  className={`ns-nav-pill${section === s.key ? ' active' : ''}`}
                  aria-current={section === s.key ? 'true' : undefined}
                  data-badge={badge?.icon === 'check' ? undefined : (badge?.text || undefined)}
                  data-badge-dot={badge?.icon === 'check' ? badge.tone : undefined}
                  data-badge-tone={badge?.icon === 'check' ? undefined : (badge?.tone || undefined)}
                  title={badge?.title || undefined}
                  onClick={() => setSection(s.key)}
                >
                  {label}
                </button>
              );
            })}
          </nav>
          {open && (
            <button type="button" className="modal-close" aria-label="Close group info" onClick={requestCloseSheet}><CloseIcon size={16} /></button>
          )}
        </div>
        <div className="ns-sheet-body">
          {innerBody}
        </div>
      </div>
    </>
  );
}

export default GroupInfoSheet;