import { useState, useMemo } from 'react';
import { DEFAULT_CURRENCY, formatMoney, getCurrencySymbol } from '@splitdumb/core/currencies';
import NumberInput from './NumberInput';
import { useI18n } from './i18n';
import { copyText } from './clipboard';

/**
 * Shared AddSettlement — pure React, receives data and callbacks as props.
 *
 * Props:
 *   - members: array of { id, name, color, venmo_link, zelle_handle }
 *   - debts: array of { from: { id, name }, to: { id, name }, amount }
 *   - balances: optional object { [id]: { name, balance } }
 *   - adapter: { addSettlement: async (data) => settlement }
 *   - onClose: () => void
 *   - onSaved: () => void
 */
function AddSettlement({ members, debts, balances = null, baseCurrency = DEFAULT_CURRENCY, adapter, actor, onClose, onSaved }) {
  const { t } = useI18n();
  const initialFromId = actor?.id || debts[0]?.from?.id || members?.[0]?.id || '';
  const initialDebt = debts.find(d => d.from.id === initialFromId);
  const initialToId = initialDebt?.to?.id
    || debts.find(d => d.to.id !== initialFromId)?.to?.id
    || members?.find(m => m.id !== initialFromId)?.id
    || '';
  const initialAmount = (() => {
    if (!initialFromId || !initialToId) return '';
    const pairSum = debts
      .filter(d => d.from.id === initialFromId && d.to.id === initialToId)
      .reduce((sum, d) => sum + d.amount, 0);
    return pairSum > 0 ? pairSum.toString() : '';
  })();

  const [fromId, setFromId] = useState(initialFromId);
  const [toId, setToId] = useState(initialToId);
  const [amount, setAmount] = useState(initialAmount);
  const [saving, setSaving] = useState(false);
  const [copiedZelle, setCopiedZelle] = useState(false);
  const [error, setError] = useState('');

  // Amount currently suggested for this pair (0 if the suggestion has no such pair)
  const outstanding = useMemo(() => {
    if (!fromId || !toId) return 0;
    return debts.filter(d => d.from.id === fromId && d.to.id === toId)
      .reduce((sum, d) => sum + d.amount, 0);
  }, [fromId, toId, debts]);

  const handleFromChange = (fid) => {
    setFromId(fid);
    setCopiedZelle(false);
    const owed = debts.filter(d => d.from.id === fid);
    if (owed.length > 0) {
      setToId(owed[0].to.id);
      setAmount(owed[0].amount.toString());
    } else {
      const nextTo = members?.find(m => m.id !== fid)?.id || '';
      setToId(nextTo);
      setAmount('');
    }
  };

  const handleToChange = (tid) => {
    setToId(tid);
    setCopiedZelle(false);
    if (!fromId || !tid) return;
    const pairSum = debts
      .filter(d => d.from.id === fromId && d.to.id === tid)
      .reduce((sum, d) => sum + d.amount, 0);
    if (pairSum > 0) setAmount(pairSum.toString());
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    const amt = parseFloat(amount);
    if (!fromId || !toId) { setError('Select both parties'); return; }
    if (!amt || amt <= 0) { setError(`Amount must be > ${getCurrencySymbol(baseCurrency)}0`); return; }
    // Only cap when the suggestion actually has this pair — real-world payments
    // outside the suggested pairs are allowed and net out once confirmed
    if (outstanding > 0 && amt > outstanding + 0.01) { setError(`Can't exceed ${formatMoney(outstanding, baseCurrency)} — that's what's owed for this pair`); return; }
    setSaving(true);
    try {
      await adapter.addSettlement({ from_id: fromId, to_id: toId, amount: amt });
      onSaved();
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };

  const getMember = (id) => members?.find(m => m.id === id);
  const payee = getMember(toId);
  const payeeBalance = useMemo(() => {
    if (!balances || !toId || !balances[toId]) return null;
    const b = Number(balances[toId].balance);
    return Number.isFinite(b) ? b : null;
  }, [balances, toId]);

  const overpayWarning = useMemo(() => {
    if (!payee || payeeBalance === null) return '';
    const amt = parseFloat(amount);
    if (!amt || amt <= 0) return '';
    if (payeeBalance <= 0.005) {
      const balStr = formatMoney(payeeBalance, baseCurrency);
      const overpay = formatMoney(amt + Math.abs(Math.min(0, payeeBalance)), baseCurrency);
      return t('settle.alreadySettledWarn', {
        name: payee.name,
        balance: balStr,
        amount: formatMoney(amt, baseCurrency),
        overpay,
      });
    }
    if (outstanding === 0 && amt > payeeBalance + 0.01) {
      return t('settle.overpayCreditorWarn', {
        name: payee.name,
        owed: formatMoney(payeeBalance, baseCurrency),
        amount: formatMoney(amt, baseCurrency),
        overpay: formatMoney(amt - payeeBalance, baseCurrency),
      });
    }
    return '';
  }, [payee, payeeBalance, amount, outstanding, baseCurrency, t]);
  const payeeVenmoUrl = (() => {
    if (!payee?.venmo_link) return null;
    const v = String(payee.venmo_link).trim();
    const url = /^https?:\/\//i.test(v) ? v : `https://${v}`;
    return /^https?:\/\/(www\.)?venmo\.com\//i.test(url) ? url : null;
  })();

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={e => e.stopPropagation()}>
        <div className="modal-header">
          <h2 className="modal-title">{t('settle.title')}</h2>
          <button type="button" className="modal-close" onClick={onClose}>✕</button>
        </div>

        {error && <div className="error" style={{ margin: '0 0 14px' }}>{error}</div>}

        <form onSubmit={handleSubmit}>
          <div className="form-group">
            <label className="form-label">{t('settle.from')}</label>
            <select className="form-input" value={fromId} onChange={e => handleFromChange(e.target.value)}>
              <option value="">{t('settle.whoPaid')}</option>
              {members?.map(m => (
                <option key={m.id} value={m.id}>{m.name}</option>
              ))}
            </select>
          </div>

          <div className="form-group">
            <label className="form-label">{t('settle.to')}</label>
            <select className="form-input" value={toId} onChange={e => handleToChange(e.target.value)}>
              <option value="">{t('settle.whoReceived')}</option>
              {members?.filter(m => m.id !== fromId).map(m => (
                <option key={m.id} value={m.id}>{m.name}</option>
              ))}
            </select>
          </div>

          {payee && (
            <div style={{ background: 'var(--surface2)', border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)', padding: '10px 12px', marginBottom: 14 }}>
              <div style={{ fontSize: '0.72rem', fontWeight: 600, color: 'var(--text-muted)', marginBottom: 6 }}>
                {t('settle.paymentInfo', { name: payee.name })}
              </div>
              {payeeVenmoUrl || payee.zelle_handle ? (
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                  {payeeVenmoUrl && (
                    <a
                      className="pay-link pay-venmo"
                      href={payeeVenmoUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      Venmo
                    </a>
                  )}
                  {payee.zelle_handle && (
                    <button
                      type="button"
                      className="pay-link pay-zelle"
                      onClick={async () => {
                        const ok = await copyText(payee.zelle_handle);
                        if (ok) {
                          setCopiedZelle(true);
                          setTimeout(() => setCopiedZelle(false), 2000);
                        }
                      }}
                    >
                      {copiedZelle ? t('gp.copied') : `Zelle: ${payee.zelle_handle}`}
                    </button>
                  )}
                </div>
              ) : (
                <div style={{ fontSize: '0.78rem', color: 'var(--text-dim)' }}>
                  {t('settle.noPaymentInfo', { name: payee.name })}
                </div>
              )}
            </div>
          )}

          <div className="form-group">
            <label className="form-label">{t('settle.amount')}</label>
            <NumberInput step="0.01" min="0.01" placeholder="0.00"
              value={amount} onChange={e => setAmount(e.target.value)} />
            {outstanding > 0 ? (
              <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)', marginTop: 4 }}>
                {t('settle.suggested', { amount: formatMoney(outstanding, baseCurrency) })}
              </div>
            ) : (
              fromId && toId && (
                <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)', marginTop: 4 }}>
                  {t('settle.noSuggested')}
                </div>
              )
            )}
          </div>

          {fromId && toId && amount && (
            <div style={{ background: 'var(--surface2)', borderRadius: 'var(--radius-sm)', padding: 12, marginBottom: 14 }}>
              <label className="form-label" style={{ fontSize: '0.72rem', marginBottom: 4 }}>{t('settle.preview')}</label>
              <div style={{ fontSize: '0.85rem' }}>
                <strong>{getMember(fromId)?.name}</strong> → <strong>{getMember(toId)?.name}</strong>{' '}
                <span style={{ fontWeight: 700 }}>{formatMoney(parseFloat(amount || 0), baseCurrency)}</span>
              </div>
            </div>
          )}

          {overpayWarning && (
            <div
              role="alert"
              data-testid="overpay-creditor-warning"
              style={{
                background: 'rgba(217, 119, 6, 0.12)',
                border: '1px solid rgba(217, 119, 6, 0.45)',
                color: '#b45309',
                borderRadius: 'var(--radius-sm)',
                padding: '10px 12px',
                marginBottom: 14,
                fontSize: '0.8rem',
                lineHeight: 1.45,
                fontWeight: 500,
              }}
            >
              ⚠️ {overpayWarning}
            </div>
          )}

          <div style={{ display: 'flex', gap: 10 }}>
            <button className="btn btn-secondary" type="button" onClick={onClose} style={{ flex: '0 0 auto', width: 'auto' }}>
              {t('common.cancel')}
            </button>
            <button className="btn btn-primary" type="submit" disabled={saving} style={{ flex: 1 }}>
              {saving ? t('common.saving') : (overpayWarning ? t('settle.confirmOverpayBtn') : t('settle.title'))}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

export default AddSettlement;