/**
 * StayView — the group's stay/accommodation quick reference (Release 1).
 * Read card with Copy address / Open map / safe listing link, plus a labeled
 * edit form (create-or-update singleton via PUT .../stay with expected_revision).
 *
 * Datetimes are LOCAL wall-clock 'YYYY-MM-DDTHH:mm' or date-only strings and are
 * displayed exactly as typed (see ui/src/dateFormat.js fmtWallDateTime) — the app
 * never converts them between timezones. A 409 shows an inline notice with
 * Load latest (same pattern as notes); other save failures keep the form.
 *
 * Props:
 *   - info: { stay, ... } (GroupInfoSheet local state)
 *   - adapter: { saveStay(data), deleteStay() }
 *   - onInfoPatch(updater): functional update of the sheet's local info state
 *   - onRefreshInfo: () => void (refetch after mutations)
 *   - askConfirm(title, message, action, confirmLabel): styled destructive confirm
 */
import { useState, useRef } from 'react';
import { fmtWallDateTime, fmtNoteDate } from './dateFormat';
import { copyText } from './clipboard';
import { useI18n } from './i18n';
import { HomeIcon, CopyIcon, CheckIcon, MapIcon, PencilIcon, TrashIcon } from './Icons';

const BLANK_FORM = {
  title: '', address: '', listing_url: '', checkin_at: '', checkout_at: '',
  timezone: '', instructions: '', parking: '', wifi: '', contact_name: '', contact_phone: '',
};

// Common timezones first in the select; the rest follow platform order.
const COMMON_TIMEZONES = [
  'America/New_York', 'America/Chicago', 'America/Denver', 'America/Los_Angeles',
  'America/Anchorage', 'Pacific/Honolulu', 'Europe/London', 'Europe/Paris',
  'Europe/Berlin', 'Europe/Madrid', 'Asia/Tokyo', 'Asia/Shanghai', 'Asia/Kolkata',
  'Australia/Sydney', 'UTC',
];
function timezoneOptions() {
  let all = [];
  try {
    all = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : [];
  } catch (err) { all = []; }
  if (!Array.isArray(all) || all.length === 0) return COMMON_TIMEZONES.slice();
  const rest = all.filter(tz => !COMMON_TIMEZONES.includes(tz)).sort();
  return [...COMMON_TIMEZONES.filter(tz => all.includes(tz)), ...rest];
}

const formOfStay = (stay) => stay
  ? {
      title: stay.title || '', address: stay.address || '', listing_url: stay.listing_url || '',
      checkin_at: stay.checkin_at || '', checkout_at: stay.checkout_at || '',
      timezone: stay.timezone || '', instructions: stay.instructions || '',
      parking: stay.parking || '', wifi: stay.wifi || '',
      contact_name: stay.contact_name || '', contact_phone: stay.contact_phone || '',
    }
  : { ...BLANK_FORM };

// '' means "unset" — send null so validators see an explicit missing value.
const nullifyEmpties = (form) => {
  const out = {};
  for (const [k, v] of Object.entries(form)) out[k] = typeof v === 'string' && v.trim() === '' ? null : v;
  return out;
};

function StayView({ info, adapter, onInfoPatch, onRefreshInfo, askConfirm }) {
  const { t, lang } = useI18n();
  const stay = info?.stay ?? null;
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState(null);
  const [base, setBase] = useState(null);
  const [baseRevision, setBaseRevision] = useState(undefined);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const [error, setError] = useState('');
  const [conflict, setConflict] = useState(null); // server stay from a 409
  const [copied, setCopied] = useState(false);

  const startEdit = () => {
    setForm(formOfStay(stay));
    setBase(formOfStay(stay));
    setBaseRevision(stay?.revision);
    setEditing(true);
    setError('');
    setConflict(null);
  };
  const exitEdit = () => { setEditing(false); setForm(null); setBase(null); setError(''); setConflict(null); };

  const isDirty = form && base && Object.keys(base).some(k => form[k] !== base[k]);

  const cancelEdit = () => {
    if (isDirty) {
      askConfirm(t('trip.discardTitle'), t('trip.stayDiscardMsg'), () => exitEdit(), t('trip.discard'));
      return;
    }
    exitEdit();
  };

  const save = async () => {
    if (!adapter?.saveStay || savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    setError('');
    try {
      const saved = await adapter.saveStay({
        ...nullifyEmpties(form),
        ...(baseRevision === undefined ? {} : { expected_revision: baseRevision }),
      });
      onInfoPatch(prev => ({ ...(prev || {}), stay: saved }));
      exitEdit();
      onRefreshInfo?.();
    } catch (err) {
      if (err?.status === 409 && err.body?.stay) {
        setConflict(err.body.stay);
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
    const next = formOfStay(conflict);
    setForm(next);
    setBase(next);
    setBaseRevision(conflict.revision);
    onInfoPatch(prev => ({ ...(prev || {}), stay: conflict }));
    setConflict(null);
    setError('');
  };

  const askDelete = () => askConfirm(
    t('trip.stayClearTitle'),
    t('trip.stayClearMsg'),
    async () => {
      if (!adapter?.deleteStay) return;
      try {
        await adapter.deleteStay();
        onInfoPatch(prev => ({ ...(prev || {}), stay: null }));
        exitEdit();
        onRefreshInfo?.();
      } catch (err) {
        setError(err?.message || t('common.deleteFailed'));
      }
    },
    t('trip.stayClearBtn'),
    { destructive: true, showTrash: true },
  );

  const copyAddress = async () => {
    const ok = await copyText(stay.address || '');
    if (ok) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } else {
      setError(t('trip.copyFailed'));
    }
  };

  const set = (k) => (e) => setForm(prev => ({ ...prev, [k]: e.target.value }));

  if (editing && form) {
    const timezones = timezoneOptions();
    return (
      <fieldset className="ns-stay-form" disabled={saving} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
        <div className="ns-conflict-wrap">
          {conflict && (
            <div className="ns-conflict" role="alert">
              {t('trip.stayConflictNotice')}
              <div className="ns-conflict-actions">
                <button type="button" className="btn btn-ghost btn-xs" onClick={loadLatest}>{t('trip.loadLatest')}</button>
              </div>
            </div>
          )}
          {error && <div className="error" role="alert">{error}</div>}
        </div>
        <label className="ns-field-label" htmlFor="ns-stay-title">{t('trip.titleLabel')}</label>
        <input id="ns-stay-title" className="form-input" type="text" maxLength={100}
          placeholder={t('trip.stayTitlePlaceholder')} value={form.title} onChange={set('title')} />
        <label className="ns-field-label" htmlFor="ns-stay-address">{t('trip.address')}</label>
        <input id="ns-stay-address" className="form-input" type="text" maxLength={300}
          placeholder={t('trip.stayAddressPlaceholder')} value={form.address} onChange={set('address')} />
        <label className="ns-field-label" htmlFor="ns-stay-listing">{t('trip.stayListingUrl')}</label>
        <input id="ns-stay-listing" className="form-input" type="url" maxLength={500}
          placeholder="https://…" value={form.listing_url} onChange={set('listing_url')} />
        <div className="ns-form-grid">
          <div>
            <label className="ns-field-label" htmlFor="ns-stay-checkin">{t('trip.checkIn')}</label>
            <input id="ns-stay-checkin" className="form-input" type="datetime-local"
              value={form.checkin_at} onChange={set('checkin_at')} />
          </div>
          <div>
            <label className="ns-field-label" htmlFor="ns-stay-checkout">{t('trip.checkOut')}</label>
            <input id="ns-stay-checkout" className="form-input" type="datetime-local"
              value={form.checkout_at} onChange={set('checkout_at')} />
          </div>
        </div>
        <label className="ns-field-label" htmlFor="ns-stay-tz">{t('trip.stayTimezone')}</label>
        <select id="ns-stay-tz" className="form-input" value={form.timezone} onChange={set('timezone')}>
          <option value="">{t('trip.stayTimezoneUnset')}</option>
          {timezones.map(tz => <option key={tz} value={tz}>{tz}</option>)}
        </select>
        <label className="ns-field-label" htmlFor="ns-stay-instructions">{t('trip.stayInstructions')}</label>
        <textarea id="ns-stay-instructions" className="form-input ns-body-input" maxLength={2000} rows={3}
          placeholder={t('trip.stayInstructionsPlaceholder')} value={form.instructions} onChange={set('instructions')} />
        <label className="ns-field-label" htmlFor="ns-stay-parking">{t('trip.stayParking')}</label>
        <input id="ns-stay-parking" className="form-input" type="text" maxLength={2000}
          placeholder={t('trip.stayParkingPlaceholder')} value={form.parking} onChange={set('parking')} />
        <label className="ns-field-label" htmlFor="ns-stay-wifi">{t('trip.stayWifi')}</label>
        <input id="ns-stay-wifi" className="form-input" type="text" maxLength={2000}
          placeholder={t('trip.stayWifiPlaceholder')} value={form.wifi} onChange={set('wifi')} />
        <div className="ns-form-grid">
          <div>
            <label className="ns-field-label" htmlFor="ns-stay-contact-name">{t('trip.stayContactName')}</label>
            <input id="ns-stay-contact-name" className="form-input" type="text" maxLength={60}
              value={form.contact_name} onChange={set('contact_name')} />
          </div>
          <div>
            <label className="ns-field-label" htmlFor="ns-stay-contact-phone">{t('trip.stayContactPhone')}</label>
            <input id="ns-stay-contact-phone" className="form-input" type="text" maxLength={60}
              value={form.contact_phone} onChange={set('contact_phone')} />
          </div>
        </div>
        <div className="ns-sticky-actions">
          <span className="ns-sticky-status" aria-live="polite">
            {saving ? t('trip.statusSaving') : error ? t('trip.statusSaveFailed') : isDirty ? t('trip.statusUnsaved') : ''}
          </span>
          <button type="button" className="btn btn-ghost btn-xs" onClick={cancelEdit}>{t('common.cancel')}</button>
          <button type="button" className="btn btn-primary btn-xs" disabled={saving} onClick={save}>
            {saving ? t('trip.statusSaving') : t('trip.staySaveBtn')}
          </button>
        </div>
      </fieldset>
    );
  }

  if (!stay) {
    return (
      <div className="empty-state">
        <span className="icon-badge is-round is-slate"><HomeIcon size={20} /></span>
        <p>{t('trip.noStay')}</p>
        <p style={{ fontSize: '0.82rem' }}>{t('trip.stayNoDetailsSub')}</p>
        <button type="button" className="btn btn-primary btn-xs" style={{ marginTop: 10 }} onClick={startEdit}>{t('trip.addStay')}</button>
      </div>
    );
  }

  const mapUrl = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(stay.address || '')}`;
  const listingUrl = String(stay.listing_url || '');
  const isSafeUrl = /^https?:\/\//i.test(listingUrl);

  return (
    <div className="ns-stay">
      {error && <div className="error" role="alert">{error}</div>}
      <div className="ns-stay-card">
        <div className="ns-stay-head">
          <h3 className="ns-stay-title">{stay.title || t('trip.stay')}</h3>
          {stay.timezone && <span className="ns-stay-tz">{stay.timezone}</span>}
        </div>
        {stay.address && (
          <div className="ns-stay-row">
            <span className="ns-stay-label">{t('trip.address')}</span>
            <span className="ns-stay-value">{stay.address}</span>
            <span className="ns-stay-row-actions">
              <button type="button" className="btn btn-ghost btn-xs" onClick={copyAddress}>
                {copied ? <><CheckIcon size={12} /><span>{t('trip.copied')}</span></> : <><CopyIcon size={12} /><span>{t('trip.copyAddress')}</span></>}
              </button>
              <a className="btn btn-ghost btn-xs" href={mapUrl} target="_blank" rel="noopener noreferrer">
                <MapIcon size={12} /><span>{t('trip.openMap')}</span>
              </a>
            </span>
          </div>
        )}
        {isSafeUrl && (
          <div className="ns-stay-row">
            <span className="ns-stay-label">{t('trip.listing')}</span>
            <a className="ns-stay-value ns-stay-link" href={listingUrl} target="_blank" rel="noopener noreferrer">{listingUrl}</a>
          </div>
        )}
        {(stay.checkin_at || stay.checkout_at) && (
          <div className="ns-form-grid ns-stay-times">
            <div className="ns-stay-time">
              <span className="ns-stay-label">{t('trip.checkIn')}</span>
              <span className="ns-stay-value">{fmtWallDateTime(stay.checkin_at, lang) || '—'}</span>
            </div>
            <div className="ns-stay-time">
              <span className="ns-stay-label">{t('trip.checkOut')}</span>
              <span className="ns-stay-value">{fmtWallDateTime(stay.checkout_at, lang) || '—'}</span>
            </div>
          </div>
        )}
        {stay.instructions && (
          <div className="ns-stay-block">
            <span className="ns-stay-label">{t('trip.stayInstructions')}</span>
            <div className="ns-stay-pre">{stay.instructions}</div>
          </div>
        )}
        {stay.parking && (
          <div className="ns-stay-block">
            <span className="ns-stay-label">{t('trip.stayParking')}</span>
            <div className="ns-stay-pre">{stay.parking}</div>
          </div>
        )}
        {stay.wifi && (
          <div className="ns-stay-block">
            <span className="ns-stay-label">{t('trip.stayWifi')}</span>
            <div className="ns-stay-pre">{stay.wifi}</div>
          </div>
        )}
        {(stay.contact_name || stay.contact_phone) && (
          <div className="ns-stay-row">
            <span className="ns-stay-label">{t('trip.stayContact')}</span>
            <span className="ns-stay-value">{[stay.contact_name, stay.contact_phone].filter(Boolean).join(' · ')}</span>
          </div>
        )}
        <div className="ns-stay-meta">
          {t('trip.updatedAt', { date: fmtNoteDate(stay.updated_at || stay.created_at, lang) })}
        </div>
        <div className="ns-sticky-actions">
          <span className="ns-flex" />
          <button type="button" className="btn btn-ghost btn-xs" onClick={startEdit}><PencilIcon size={12} /><span>{t('common.edit')}</span></button>
          <button type="button" className="btn btn-danger-outline btn-xs" onClick={askDelete}><TrashIcon size={12} /><span>{t('trip.stayClearBtn')}</span></button>
        </div>
      </div>
    </div>
  );
}

export default StayView;