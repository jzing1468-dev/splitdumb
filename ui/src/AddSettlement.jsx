import { useState, useMemo, useEffect, useRef } from 'react';
import { CURRENCIES, DEFAULT_CURRENCY, formatMoney, getCurrencySymbol } from '@splitdumb/core/currencies';
import { useI18n } from './i18n';
import { copyText } from './clipboard';
import { CloseIcon, RefreshIcon, AlertTriangleIcon, CheckIcon, PaperclipIcon } from './Icons';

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
function AddSettlement({ members, debts, balances = null, baseCurrency = DEFAULT_CURRENCY, currencyMode = 'fixed', initialConvertCurrency = null, initialConvertRate = '', adapter, actor, onClose, onSaved }) {
  const { t } = useI18n();
  const actorOutgoing = actor?.id ? debts.find(d => d.from.id === actor.id) : null;
  const actorIncoming = !actorOutgoing && actor?.id ? debts.find(d => d.to.id === actor.id) : null;
  const initialFromId = actorOutgoing?.from?.id
    || actorIncoming?.from?.id
    || debts[0]?.from?.id
    || actor?.id
    || members?.[0]?.id
    || '';
  const initialToId = actorOutgoing?.to?.id
    || actorIncoming?.to?.id
    || debts.find(d => d.from.id === initialFromId)?.to?.id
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
  const [proofFile, setProofFile] = useState(null);
  const [saving, setSaving] = useState(false);
  const [copiedZelle, setCopiedZelle] = useState(false);
  const [error, setError] = useState('');

  const defaultTargetCur = baseCurrency === DEFAULT_CURRENCY ? 'EUR' : DEFAULT_CURRENCY;
  const [convertEnabled, setConvertEnabled] = useState(Boolean(initialConvertCurrency && initialConvertCurrency !== baseCurrency));
  const [targetCurrency, setTargetCurrency] = useState(
    initialConvertCurrency && initialConvertCurrency !== baseCurrency ? initialConvertCurrency : defaultTargetCur
  );
  const [exchangeRate, setExchangeRate] = useState(initialConvertRate ? String(initialConvertRate) : '');
  const [fetchingRate, setFetchingRate] = useState(false);
  const [rateError, setRateError] = useState('');
  const rateReqRef = useRef(0);

  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Escape' && !saving) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, saving]);

  const parsedRate = parseFloat(exchangeRate);
  const hasValidRate = Number.isFinite(parsedRate) && parsedRate > 0;
  const convertedSettlementAmount = useMemo(() => {
    const amt = parseFloat(amount);
    if (!convertEnabled || !hasValidRate || !Number.isFinite(amt) || amt <= 0) return null;
    return Math.round(amt * parsedRate * 100) / 100;
  }, [convertEnabled, hasValidRate, amount, parsedRate]);

  const fetchRate = async (toCur) => {
    if (!adapter?.getExchangeRate || !toCur || toCur === baseCurrency) return;
    const reqId = ++rateReqRef.current;
    setFetchingRate(true);
    setRateError('');
    try {
      const data = await adapter.getExchangeRate(baseCurrency, toCur);
      if (reqId !== rateReqRef.current) return;
      if (data?.rate && Number.isFinite(Number(data.rate))) {
        setExchangeRate(String(Number(data.rate.toFixed(6))));
      }
    } catch {
      if (reqId !== rateReqRef.current) return;
      setRateError(t('currency.rateFetchError'));
    } finally {
      if (reqId === rateReqRef.current) setFetchingRate(false);
    }
  };

  const handleToggleConvert = (checked) => {
    setConvertEnabled(checked);
    setRateError('');
    if (checked && !exchangeRate && targetCurrency !== baseCurrency && adapter?.getExchangeRate) {
      fetchRate(targetCurrency);
    }
  };

  const handleTargetCurrencyChange = (nextCur) => {
    rateReqRef.current += 1;
    setFetchingRate(false);
    setTargetCurrency(nextCur);
    setRateError('');
    if (nextCur === baseCurrency) {
      setExchangeRate('');
    } else if (adapter?.getExchangeRate) {
      fetchRate(nextCur);
    }
  };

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
    if (!fromId || !tid) { setAmount(''); return; }
    const pairSum = debts
      .filter(d => d.from.id === fromId && d.to.id === tid)
      .reduce((sum, d) => sum + d.amount, 0);
    setAmount(pairSum > 0 ? pairSum.toString() : '');
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    const amt = parseFloat(amount);
    if (!fromId || !toId) { setError(t('settle.errBothParties')); return; }
    if (!amt || amt <= 0) { setError(t('settle.errAmountPositive', { symbol: getCurrencySymbol(baseCurrency) })); return; }
    // Only cap when the suggestion actually has this pair — real-world payments
    // outside the suggested pairs are allowed and net out once confirmed
    if (outstanding > 0 && amt > outstanding + 0.01) { setError(t('settle.errExceedsOwed', { amount: formatMoney(outstanding, baseCurrency) })); return; }
    const isConverting = convertEnabled && targetCurrency !== baseCurrency;
    if (isConverting && !hasValidRate) { setError(t('currency.rateRequired')); return; }
    setSaving(true);
    try {
      const payload = { from_id: fromId, to_id: toId, amount: amt };
      if (isConverting) {
        payload.settled_currency = targetCurrency;
        payload.exchange_rate = parsedRate;
        payload.settled_amount = Math.round(amt * parsedRate * 100) / 100;
      }
      const created = await adapter.addSettlement(payload);
      if (proofFile && created?.id && adapter?.uploadSettlementAttachment) {
        try {
          await adapter.uploadSettlementAttachment(created.id, proofFile);
        } catch (uerr) {
          console.error('Settlement proof upload failed:', uerr);
        }
      }
      onSaved();
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };

  const getMember = (id) => members?.find(m => m.id === id);
  const memberBal = (id) => {
    if (!balances || !id || !balances[id]) return null;
    const b = Number(balances[id].balance);
    return Number.isFinite(b) ? b : null;
  };
  const fromOptions = useMemo(() => {
    const outgoingIds = new Set(debts.map(d => d.from.id));
    const list = [...(members || [])];
    const rank = (m) => {
      if (outgoingIds.has(m.id)) return 0;
      const b = memberBal(m.id);
      if (b !== null && b < -0.005) return 1;
      return 2;
    };
    return list.sort((a, b) => rank(a) - rank(b));
  }, [members, debts, balances]);
  const toOptions = useMemo(() => {
    const suggestedIds = new Set(fromId ? debts.filter(d => d.from.id === fromId).map(d => d.to.id) : []);
    const list = (members || []).filter(m => m.id !== fromId);
    const rank = (m) => {
      if (suggestedIds.has(m.id)) return 0;
      const b = memberBal(m.id);
      if (b !== null && b > 0.005) return 1;
      return 2;
    };
    return list.sort((a, b) => rank(a) - rank(b));
  }, [members, debts, balances, fromId]);
  const formatMemberOption = (m) => {
    const b = memberBal(m.id);
    if (b === null || Math.abs(b) <= 0.005) return m.name;
    return b < 0
      ? `${m.name} (${t('settle.owesCue', { amount: formatMoney(Math.abs(b), baseCurrency) })})`
      : `${m.name} (${t('settle.owedCue', { amount: formatMoney(b, baseCurrency) })})`;
  };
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
    if (payeeBalance < -0.005) {
      const balStr = formatMoney(payeeBalance, baseCurrency);
      const overpay = formatMoney(amt + Math.abs(payeeBalance), baseCurrency);
      return t('settle.payeeOwesWarn', {
        name: payee.name,
        balance: balStr,
        amount: formatMoney(amt, baseCurrency),
        overpay,
      });
    }
    if (payeeBalance <= 0.005) {
      const balStr = formatMoney(payeeBalance, baseCurrency);
      const overpay = formatMoney(amt, baseCurrency);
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
      <div className="modal" role="dialog" aria-modal="true" aria-label={t('settle.title')} onClick={e => e.stopPropagation()}>
        <div className="modal-header">
          <h2 className="modal-title">{t('settle.title')}</h2>
          <button type="button" className="modal-close" onClick={onClose} aria-label={t('common.close')}><CloseIcon size={16} /></button>
        </div>

        {error && <div className="error" style={{ margin: '0 0 14px' }}>{error}</div>}

        <form onSubmit={handleSubmit}>
          <div className="form-group">
            <label className="form-label">{t('settle.from')}</label>
            <select className="form-input" value={fromId} onChange={e => handleFromChange(e.target.value)}>
              <option value="">{t('settle.whoPaid')}</option>
              {fromOptions.map(m => (
                <option key={m.id} value={m.id}>{formatMemberOption(m)}</option>
              ))}
            </select>
          </div>

          <div className="form-group">
            <label className="form-label">{t('settle.to')}</label>
            <select className="form-input" value={toId} onChange={e => handleToChange(e.target.value)}>
              <option value="">{t('settle.whoReceived')}</option>
              {toOptions.map(m => (
                <option key={m.id} value={m.id}>{formatMemberOption(m)}</option>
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
                      {copiedZelle ? <span className="inline-icon"><CheckIcon size={12} /><span>{t('gp.copied')}</span></span> : `Zelle: ${payee.zelle_handle}`}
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
            <label className="form-label">
              {t('settle.amount')}{(convertEnabled || currencyMode === 'variable' || baseCurrency !== DEFAULT_CURRENCY) ? ` (${baseCurrency})` : ''}
            </label>
            <input
              type="number"
              inputMode="decimal"
              className="form-input"
              step="0.01"
              min="0.01"
              placeholder="0.00"
              value={amount}
              onChange={e => setAmount(e.target.value)}
            />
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

          {Boolean(adapter?.getExchangeRate) && (
            <div className="form-group">
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontSize: '0.84rem', fontWeight: 500 }}>
                <input
                  type="checkbox"
                  checked={convertEnabled}
                  onChange={e => handleToggleConvert(e.target.checked)}
                />
                <span>{t('settle.convertToggle')}</span>
              </label>
              {convertEnabled && (
                <div style={{ marginTop: 8, padding: '8px 10px', borderRadius: 8, background: 'var(--bg-elevated, rgba(255,255,255,0.04))', border: '1px solid var(--border)', display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                    <label className="form-label" style={{ margin: 0, fontSize: '0.78rem', whiteSpace: 'nowrap' }}>
                      {t('settle.convertTarget')}
                    </label>
                    <select
                      className="form-input"
                      style={{ width: 'auto', minWidth: 96, padding: '4px 8px', fontSize: '0.82rem' }}
                      value={targetCurrency}
                      onChange={e => handleTargetCurrencyChange(e.target.value)}
                    >
                      {CURRENCIES.filter(c => c.code !== baseCurrency).map(c => (
                        <option key={c.code} value={c.code}>{c.code} ({c.symbol.trim()})</option>
                      ))}
                    </select>
                  </div>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                    <label className="form-label" style={{ margin: 0, fontSize: '0.78rem', whiteSpace: 'nowrap' }}>
                      {t('currency.exchangeRate')}
                    </label>
                    <input
                      type="number"
                      inputMode="decimal"
                      className="form-input"
                      style={{ flex: '1 1 110px', minWidth: 96, padding: '6px 10px' }}
                      step="0.000001"
                      min="0.000001"
                      placeholder="1.00"
                      value={exchangeRate}
                      onChange={e => { setExchangeRate(e.target.value); setRateError(''); }}
                    />
                    {adapter?.getExchangeRate && (
                      <button
                        type="button"
                        className="btn btn-secondary btn-xs"
                        disabled={fetchingRate}
                        onClick={() => fetchRate(targetCurrency)}
                        style={{ width: 'auto', whiteSpace: 'nowrap' }}
                      >
                        {fetchingRate ? t('currency.fetching') : <><RefreshIcon size={12} /><span>{t('currency.fetchRate')}</span></>}
                      </button>
                    )}
                  </div>
                  {rateError && (
                    <div style={{ fontSize: '0.75rem', color: 'var(--danger, #e5534b)' }}>{rateError}</div>
                  )}
                  {hasValidRate && (
                    <div style={{ fontSize: '0.76rem', color: 'var(--text-dim)', display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
                      <span>{t('currency.rateHint', { from: baseCurrency, rate: parsedRate, to: targetCurrency })}</span>
                      {convertedSettlementAmount != null && (
                        <strong style={{ color: 'var(--text)' }}>
                          {formatMoney(convertedSettlementAmount, targetCurrency)}
                        </strong>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {Boolean(adapter?.uploadSettlementAttachment) && (
            <div className="form-group">
              <label className="form-label">{t('settle.uploadProofOptional')}</label>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <label className="btn btn-secondary btn-xs" style={{ width: 'auto', cursor: 'pointer', margin: 0 }}>
                  <PaperclipIcon size={12} />
                  <span>{proofFile ? proofFile.name : t('gp.uploadProof')}</span>
                  <input
                    type="file"
                    accept="image/*,.pdf"
                    style={{ display: 'none' }}
                    onChange={e => {
                      const f = e.target.files?.[0] || null;
                      setProofFile(f);
                      e.target.value = '';
                    }}
                  />
                </label>
                {proofFile && (
                  <button
                    type="button"
                    className="btn btn-xs btn-danger-pill"
                    onClick={() => setProofFile(null)}
                  >
                    {t('common.delete')}
                  </button>
                )}
              </div>
            </div>
          )}

          {fromId && toId && amount && (
            <div style={{ background: 'var(--surface2)', borderRadius: 'var(--radius-sm)', padding: 12, marginBottom: 14 }}>
              <label className="form-label" style={{ fontSize: '0.72rem', marginBottom: 4 }}>{t('settle.preview')}</label>
              <div style={{ fontSize: '0.85rem' }}>
                <strong>{getMember(fromId)?.name}</strong> → <strong>{getMember(toId)?.name}</strong>{' '}
                <span style={{ fontWeight: 700 }}>{formatMoney(parseFloat(amount || 0), baseCurrency)}</span>
                {convertedSettlementAmount != null && (
                  <span style={{ marginLeft: 6, color: 'var(--text-dim)', fontSize: '0.8rem' }}>
                    ({t('settle.settledAs', { amount: formatMoney(convertedSettlementAmount, targetCurrency), rate: parsedRate })})
                  </span>
                )}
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
                display: 'flex',
                alignItems: 'flex-start',
                gap: 7,
              }}
            >
              <AlertTriangleIcon size={15} />
              <span>{overpayWarning}</span>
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