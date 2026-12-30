/**
 * TravelPlansView — manual arrivals & departures board (Release 2).
 * One optional plan per member (PUT .../travel-plans/:memberId, create-or-update).
 *
 * Chronological arrival list (plans without a time last, never falsely sorted
 * as midnight), pickup flags and manually reported status; members without a
 * plan appear under 'Not shared yet' with an Add action. Datetimes are LOCAL
 * wall-clock 'YYYY-MM-DDTHH:mm' or date-only strings, displayed as typed.
 * A 409 shows an inline notice with Load latest (notes pattern).
 *
 * Props:
 *   - info: { travel_plans, ... }, members, adapter, onInfoPatch, onRefreshInfo, askConfirm
 *     adapter: { saveTravelPlan(memberId, data), deleteTravelPlan(memberId) }
 */
import { useState, useRef } from 'react';
import { fmtWallDateTime, fmtNoteDate } from './dateFormat';
import { useI18n } from './i18n';
import { PlaneLandingIcon, CarIcon, PencilIcon, TrashIcon } from './Icons';

const STATUS_KEYS = {
  planned: 'trip.arrivalsStatusPlanned',
  on_the_way: 'trip.arrivalsStatusMoving',
  arrived: 'trip.arrivalsStatusArrived',
};

const formOfPlan = (plan) => ({
  arrival_at: plan?.arrival_at || '',
  arrival_place: plan?.arrival_place || '',
  arrival_detail: plan?.arrival_detail || '',
  departure_at: plan?.departure_at || '',
  departure_place: plan?.departure_place || '',
  pickup_requested: Boolean(plan?.pickup_requested),
  pickup_by: plan?.pickup_by || '',
  status: plan?.status || '',
  notes: plan?.notes || '',
});

const nullifyEmpties = (form) => {
  const out = {};
  for (const [k, v] of Object.entries(form)) {
    if (v === '') out[k] = null;
    else if (v === undefined) out[k] = null;
    else out[k] = v;
  }
  return out;
};

/** Sort by arrival time string (lexicographic works for local ISO-ish forms); untimed last. */
function byArrival(a, b) {
  const av = a.arrival_at || '';
  const bv = b.arrival_at || '';
  if (!av && !bv) return String(a.member_id) < String(b.member_id) ? -1 : 1;
  if (!av) return 1;
  if (!bv) return -1;
  return av < bv ? -1 : av > bv ? 1 : 0;
}

function StatusBadge({ status, t }) {
  const cls = status === 'arrived' ? 'arrived' : status === 'on_the_way' ? 'moving' : 'planned';
  const label = STATUS_KEYS[status] ? t(STATUS_KEYS[status]) : status;
  return <span className={`ns-status ns-status-${cls}`}>{label}</span>;
}

function PlanForm({ form, setForm, members, saving, error, conflict, onSave, onLoadLatest, onCancel, onDelete, isExisting, t }) {
  const set = (k) => (e) => setForm(prev => ({ ...prev, [k]: e.target.value }));
  return (
    <fieldset className="ns-edit-form" disabled={saving} style={{ minWidth: 0, margin: 0 }}>
      {conflict && (
        <div className="ns-conflict" role="alert">
          {t('trip.arrivalsConflictNotice')}
          <div className="ns-conflict-actions">
            <button type="button" className="btn btn-ghost btn-xs" onClick={onLoadLatest}>{t('trip.loadLatest')}</button>
          </div>
        </div>
      )}
      {error && <div className="error" role="alert">{error}</div>}
      <div className="ns-form-grid">
        <div>
          <label className="ns-field-label" htmlFor="ns-plan-arrival">{t('trip.arrivalsArrival')}</label>
          <input id="ns-plan-arrival" className="form-input" type="datetime-local" value={form.arrival_at} onChange={set('arrival_at')} />
        </div>
        <div>
          <label className="ns-field-label" htmlFor="ns-plan-departure">{t('trip.arrivalsDeparture')}</label>
          <input id="ns-plan-departure" className="form-input" type="datetime-local" value={form.departure_at} onChange={set('departure_at')} />
        </div>
      </div>
      <label className="ns-field-label" htmlFor="ns-plan-arrival-place">{t('trip.arrivalsArrivalPlace')}</label>
      <input id="ns-plan-arrival-place" className="form-input" type="text" maxLength={120}
        placeholder={t('trip.arrivalsArrivalPlacePh')} value={form.arrival_place} onChange={set('arrival_place')} />
      <label className="ns-field-label" htmlFor="ns-plan-arrival-detail">{t('trip.arrivalsArrivalDetail')}</label>
      <input id="ns-plan-arrival-detail" className="form-input" type="text" maxLength={200}
        placeholder={t('trip.arrivalsArrivalDetailPh')} value={form.arrival_detail} onChange={set('arrival_detail')} />
      <label className="ns-field-label" htmlFor="ns-plan-departure-place">{t('trip.arrivalsDeparturePlace')}</label>
      <input id="ns-plan-departure-place" className="form-input" type="text" maxLength={120}
        placeholder={t('trip.arrivalsDeparturePlacePh')} value={form.departure_place} onChange={set('departure_place')} />
      <label className="ns-check">
        <input type="checkbox" checked={form.pickup_requested}
          onChange={e => setForm(prev => ({ ...prev, pickup_requested: e.target.checked }))} />
        {t('trip.arrivalsNeedsPickup')}
      </label>
      <div className="ns-form-grid">
        <div>
          <label className="ns-field-label" htmlFor="ns-plan-pickup-by">{t('trip.arrivalsPickupBy')}</label>
          <select id="ns-plan-pickup-by" className="form-input" value={form.pickup_by} onChange={set('pickup_by')}>
            <option value="">—</option>
            {members.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
          </select>
        </div>
        <div>
          <label className="ns-field-label" htmlFor="ns-plan-status">{t('trip.arrivalsStatus')}</label>
          <select id="ns-plan-status" className="form-input" value={form.status} onChange={set('status')}>
            <option value="">{t('trip.arrivalsStatusUnset')}</option>
            <option value="planned">{t('trip.arrivalsStatusPlanned')}</option>
            <option value="on_the_way">{t('trip.arrivalsStatusMoving')}</option>
            <option value="arrived">{t('trip.arrivalsStatusArrived')}</option>
          </select>
        </div>
      </div>
      <label className="ns-field-label" htmlFor="ns-plan-notes">{t('trip.notes')}</label>
      <textarea id="ns-plan-notes" className="form-input ns-body-input" maxLength={500} rows={2}
        placeholder={t('trip.arrivalsNotesPh')} value={form.notes} onChange={set('notes')} />
      <div className="ns-sticky-actions">
        <span className="ns-sticky-status" aria-live="polite">{saving ? t('trip.statusSaving') : ''}</span>
        <button type="button" className="btn btn-ghost btn-xs" onClick={onCancel}>{t('common.cancel')}</button>
        <button type="button" className="btn btn-primary btn-xs" disabled={saving} onClick={onSave}>
          {saving ? t('trip.statusSaving') : t('trip.arrivalsSaveBtn')}
        </button>
      </div>
      {isExisting && (
        <div className="ns-form-danger">
          <button type="button" className="btn btn-danger-outline btn-xs" onClick={onDelete}><TrashIcon size={12} /><span>{t('trip.arrivalsDeleteBtn')}</span></button>
        </div>
      )}
    </fieldset>
  );
}

function TravelPlansView({ info, members = [], adapter, onInfoPatch, onRefreshInfo, askConfirm }) {
  const { t, lang } = useI18n();
  const plans = info?.travel_plans || [];
  const [editingId, setEditingId] = useState(null); // member id being edited
  const [form, setForm] = useState(null);
  const [base, setBase] = useState(null);
  const [baseRevision, setBaseRevision] = useState(undefined);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const [error, setError] = useState('');
  const [conflict, setConflict] = useState(null); // server plan from a 409

  const planByMember = (mid) => plans.find(p => String(p.member_id) === String(mid)) || null;
  const memberById = (mid) => members.find(m => String(m.id) === String(mid)) || null;

  const startEdit = (memberId) => {
    const plan = planByMember(memberId);
    setEditingId(String(memberId));
    setForm(formOfPlan(plan));
    setBase(formOfPlan(plan));
    setBaseRevision(plan?.revision);
    setError('');
    setConflict(null);
  };
  const exitEdit = () => { setEditingId(null); setForm(null); setBase(null); setError(''); setConflict(null); };

  const isDirty = form && base && Object.keys(base).some(k => form[k] !== base[k]);

  const cancelEdit = () => {
    if (isDirty) {
      askConfirm(t('trip.discardTitle'), t('trip.arrivalsDiscardMsg'), () => exitEdit(), t('trip.discard'));
      return;
    }
    exitEdit();
  };

  const save = async () => {
    if (!adapter?.saveTravelPlan || editingId == null || savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    setError('');
    try {
      const saved = await adapter.saveTravelPlan(editingId, {
        ...nullifyEmpties(form),
        ...(baseRevision === undefined ? {} : { expected_revision: baseRevision }),
      });
      onInfoPatch(prev => {
        const list = (prev?.travel_plans || []).slice();
        const i = list.findIndex(p => String(p.member_id) === String(saved.member_id));
        if (i >= 0) list[i] = saved; else list.push(saved);
        return { ...(prev || {}), travel_plans: list };
      });
      exitEdit();
      onRefreshInfo?.();
    } catch (err) {
      if (err?.status === 409 && err.body?.travel_plan) {
        setConflict(err.body.travel_plan);
      } else {
        setError(err?.message || t('common.saveFailed'));
      }
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const loadLatest = () => {
    if (!conflict) return;
    const next = formOfPlan(conflict);
    setForm(next);
    setBase(next);
    setBaseRevision(conflict.revision);
    onInfoPatch(prev => {
      const list = (prev?.travel_plans || []).filter(p => String(p.member_id) !== String(conflict.member_id));
      list.push(conflict);
      return { ...(prev || {}), travel_plans: list };
    });
    setConflict(null);
    setError('');
  };

  const askDeletePlan = () => {
    const member = memberById(editingId);
    askConfirm(
      t('trip.arrivalsDeleteTitle'),
      t('trip.arrivalsDeleteMsg', { name: member?.name || t('trip.arrivalsMemberFallback') }),
      async () => {
        if (!adapter?.deleteTravelPlan || editingId == null) return;
        try {
          await adapter.deleteTravelPlan(editingId);
          onInfoPatch(prev => ({
            ...(prev || {}),
            travel_plans: (prev?.travel_plans || []).filter(p => String(p.member_id) !== String(editingId)),
          }));
          exitEdit();
          onRefreshInfo?.();
        } catch (err) {
          setError(err?.message || t('common.deleteFailed'));
        }
      },
      t('trip.arrivalsDeleteBtn'),
      { destructive: true, showTrash: true },
    );
  };

  const sorted = plans.slice().sort(byArrival);
  const planMemberIds = new Set(plans.map(p => String(p.member_id)));
  const missing = (Array.isArray(members) ? members : []).filter(m => !planMemberIds.has(String(m.id)));

  if (editingId != null && form) {
    const member = memberById(editingId);
    return (
      <div className="ns-travel">
        <div className="ns-travel-editing-label">
          {t('trip.arrivalsEditingFor')} <strong>{member?.name || plans.find(p => String(p.member_id) === editingId)?.member_name || t('trip.arrivalsMemberFallback')}</strong>
        </div>
        <PlanForm
          form={form} setForm={setForm} members={members}
          saving={saving} error={error} conflict={conflict}
          onSave={save} onLoadLatest={loadLatest} onCancel={cancelEdit}
          onDelete={askDeletePlan} isExisting={Boolean(planByMember(editingId))} t={t} />
      </div>
    );
  }

  return (
    <div className="ns-travel">
      {error && <div className="error" role="alert">{error}</div>}
      {sorted.length === 0 ? (
        <div className="empty-state">
          <span className="icon-badge is-round is-slate"><PlaneLandingIcon size={20} /></span>
          <p>{t('trip.noArrivals')}</p>
          <p style={{ fontSize: '0.82rem' }}>{t('trip.arrivalsEmptySub')}</p>
        </div>
      ) : (
        <>
          <div className="ns-section-label">{t('trip.arrivalsSection')}</div>
          {sorted.map(p => {
            const member = memberById(p.member_id);
            const name = p.member_name || member?.name || '?';
            const color = member?.color || '#999';
            return (
              <div key={p.member_id} className="ns-travel-row">
                <span className="member-dot" style={{ background: color }} aria-hidden="true" />
                <div className="ns-travel-main">
                  <div className="ns-travel-name">{name}</div>
                  {(p.arrival_at || p.arrival_place || p.arrival_detail) && (
                    <div className="ns-travel-line">
                      <span className="ns-travel-k">{t('trip.arrivalsArrives')}</span>
                      {p.arrival_at ? ` ${fmtWallDateTime(p.arrival_at, lang)}` : ''}
                      {p.arrival_place && <span>{p.arrival_at ? ' · ' : ' '}{p.arrival_place}</span>}
                      {p.arrival_detail && <span className="ns-travel-dim"> ({p.arrival_detail})</span>}
                    </div>
                  )}
                  {(p.departure_at || p.departure_place) && (
                    <div className="ns-travel-line">
                      <span className="ns-travel-k">{t('trip.arrivalsDeparts')}</span>
                      {p.departure_at ? ` ${fmtWallDateTime(p.departure_at, lang)}` : ''}
                      {p.departure_place && <span>{p.departure_at ? ' · ' : ' '}{p.departure_place}</span>}
                    </div>
                  )}
                  {p.notes && p.notes.trim() && (
                    <div className="ns-travel-line ns-travel-notes" style={{ whiteSpace: 'pre-wrap' }}>{p.notes}</div>
                  )}
                  {!p.arrival_at && !p.arrival_place && !p.arrival_detail && !p.departure_at && !p.departure_place && !(p.notes && p.notes.trim()) && (
                    <div className="ns-travel-line ns-travel-dim">{t('trip.arrivalsNoTimes')}</div>
                  )}
                  {p.pickup_requested && (
                    <div className="ns-travel-pickup inline-icon" style={{ gap: 5 }}><CarIcon size={13} /><span>{t('trip.arrivalsNeedsPickup')}{p.pickup_by_name ? ` · ${p.pickup_by_name}` : p.pickup_by ? ` · ${memberById(p.pickup_by)?.name || t('trip.arrivalsSomeone')}` : ''}</span></div>
                  )}
                  <div className="ns-travel-meta">
                    {p.status ? <StatusBadge status={p.status} t={t} /> : null}
                    {p.updated_at && <span>{t('trip.updatedAt', { date: fmtNoteDate(p.updated_at, lang) })}</span>}
                  </div>
                </div>
                <button type="button" className="btn btn-ghost btn-xs" onClick={() => startEdit(p.member_id)}><PencilIcon size={12} /><span>{t('common.edit')}</span></button>
              </div>
            );
          })}
        </>
      )}
      {missing.length > 0 && (
        <>
          <div className="ns-section-label">{t('trip.arrivalsNotShared')}</div>
          {missing.map(m => (
            <div key={m.id} className="ns-travel-row">
              <span className="member-dot" style={{ background: m.color || '#999' }} aria-hidden="true" />
              <div className="ns-travel-main">
                <div className="ns-travel-name">{m.name}</div>
                <div className="ns-travel-line ns-travel-dim">{t('trip.arrivalsNoPlanYet')}</div>
              </div>
              <button type="button" className="btn btn-ghost btn-xs" onClick={() => startEdit(m.id)}>{t('trip.arrivalsAddBtn')}</button>
            </div>
          ))}
        </>
      )}
    </div>
  );
}

export default TravelPlansView;