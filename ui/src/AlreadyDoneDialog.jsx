import { useEffect } from 'react';
import { useI18n } from './i18n';
import { CloseIcon } from './Icons';

function AlreadyDoneDialog({ open, busy = false, onKeep, onUncheck, onClose }) {
  const { t } = useI18n();

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        if (!busy) onClose?.();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, busy, onClose]);

  if (!open) return null;

  return (
    <div
      className="modal-backdrop"
      style={{ zIndex: 1100 }}
      onClick={(e) => {
        e.stopPropagation();
        if (!busy) onClose?.();
      }}
    >
      <div
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-label={t('gp.alreadyDoneTitle')}
        data-testid="already-done-expense-dialog"
        onClick={e => e.stopPropagation()}
        style={{ maxWidth: 400 }}
      >
        <div className="modal-header">
          <h2 className="modal-title">{t('gp.alreadyDoneTitle')}</h2>
          <button type="button" className="modal-close" onClick={onClose} disabled={busy} aria-label={t('common.close')}>
            <CloseIcon size={16} />
          </button>
        </div>
        <p style={{ fontSize: '0.9rem', color: 'var(--text-dim)', lineHeight: 1.5, marginBottom: 18 }}>
          {t('gp.alreadyDoneMsg')}
        </p>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <button type="button" className="btn btn-primary" disabled={busy} onClick={onKeep}>
            {t('gp.alreadyDoneKeep')}
          </button>
          <button type="button" className="btn btn-secondary" disabled={busy} onClick={onUncheck}>
            {t('gp.alreadyDoneUncheck')}
          </button>
          <button type="button" className="btn btn-ghost" style={{ width: '100%' }} disabled={busy} onClick={onClose}>
            {t('common.cancel')}
          </button>
        </div>
      </div>
    </div>
  );
}

export default AlreadyDoneDialog;
