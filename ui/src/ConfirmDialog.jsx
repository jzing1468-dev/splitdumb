/**
 * Shared ConfirmDialog — styled replacement for native confirm().
 *
 * Props:
 *   - title: string
 *   - message: string
 *   - confirmLabel: string (default 'Confirm') — label for the confirm button
 *   - destructive: bool (default true) — red confirm button when true
 *   - showTrash: bool (default false) — show TrashIcon (only for actual delete/clear actions)
 *   - onConfirm: () => void | Promise
 *   - onClose: () => void
 */
import { useEffect } from 'react';
import { useI18n } from './i18n';
import { CloseIcon, TrashIcon } from './Icons';

function ConfirmDialog({ title, message, confirmLabel, destructive = true, showTrash = false, onConfirm, onClose }) {
  const { t } = useI18n();

  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose?.();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="modal-backdrop" style={{ zIndex: 1200 }} onClick={(e) => { e.stopPropagation(); onClose?.(); }}>
      <div className="modal" role="dialog" aria-modal="true" aria-label={title} onClick={e => e.stopPropagation()} style={{ maxWidth: 380 }}>
        <div className="modal-header">
          <h2 className="modal-title">{title}</h2>
          <button type="button" className="modal-close" onClick={onClose} aria-label={t('common.close')}><CloseIcon size={16} /></button>
        </div>
        <p style={{ fontSize: '0.9rem', color: 'var(--text-dim)', lineHeight: 1.5, marginBottom: 18 }}>
          {message}
        </p>
        <div style={{ display: 'flex', gap: 8 }}>
          <button type="button" className="btn btn-secondary" onClick={onClose}>{t('common.cancel')}</button>
          <button type="button" className={`btn ${destructive ? 'btn-danger' : 'btn-primary'}`} onClick={onConfirm}>
            {destructive && showTrash && <TrashIcon size={14} />}
            <span>{confirmLabel || t('common.confirm')}</span>
          </button>
        </div>
      </div>
    </div>
  );
}

export default ConfirmDialog;
