import { useState, useMemo, useRef, useEffect } from 'react';
import { calculateSimplifiedDebts } from '@splitdumb/core/debts';
import { DEFAULT_CURRENCY, formatMoney, formatSignedMoney } from '@splitdumb/core/currencies';
import { useI18n } from './i18n';
import { BarChartIcon, FilledCheckCircleIcon } from './Icons';

const initialsOf = (name) => String(name || '?').trim().split(/\s+/).filter(Boolean).slice(0, 2).map(s => s[0]).join('').toUpperCase() || '?';

function parsePayers(exp) {
  if (exp.payers_data) {
    try {
      const arr = typeof exp.payers_data === 'string' ? JSON.parse(exp.payers_data) : exp.payers_data;
      if (Array.isArray(arr) && arr.length > 0) {
        return arr.map(p => ({ member_id: p.member_id || p.memberId, amount: Number(p.amount || 0) }));
      }
    } catch { /* fall through */ }
  }
  const pid = exp.payer_id || exp.payerId;
  return pid ? [{ member_id: pid, amount: Number(exp.amount || 0) }] : [];
}

/**
 * MoneyFlowAudit — Interactive Bipartite Money Flow (#1) + On-Click Audit Breakdown (#4).
 * Pure React + custom SVG (zero external chart dependencies).
 */
export default function MoneyFlowAudit({
  members = [],
  expenses = [],
  settlements = [],
  transactions = [],
  actor = null,
  coveredByHead = {},
  baseCurrency = DEFAULT_CURRENCY,
}) {
  const fmt = useMemo(() => (n) => formatMoney(n, baseCurrency), [baseCurrency]);
  const fmtSigned = useMemo(() => (n) => formatSignedMoney(n, baseCurrency), [baseCurrency]);
  const { t } = useI18n();
  const [mode, setMode] = useState('audit'); // 'audit' | 'remaining' | 'pre'
  const [selectedMemberId, setSelectedMemberId] = useState(null);
  const [selectedEdgeIdx, setSelectedEdgeIdx] = useState(null);
  const [hoveredEdgeIdx, setHoveredEdgeIdx] = useState(null);
  const [focusMe, setFocusMe] = useState(false);
  const [detailTab, setDetailTab] = useState('settlements'); // 'settlements' | 'paid' | 'shared'
  const wrapRef = useRef(null);
  const [containerWidth, setContainerWidth] = useState(640);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(entries => {
      const w = entries[0]?.contentRect?.width;
      if (w && w > 120) setContainerWidth(Math.round(w));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const computed = useMemo(() => {
    const memberById = {};
    members.forEach(m => { memberById[m.id] = m; });

    // Normalize expenses, splits, settlements for core calculateSimplifiedDebts
    const normExpenses = [];
    const flatSplits = [];
    expenses.forEach(e => {
      normExpenses.push({
        id: e.id,
        payer_id: e.payer_id || e.payerId,
        amount: Number(e.amount || 0),
        payers_data: typeof e.payers_data === 'string' ? e.payers_data : (e.payers_data ? JSON.stringify(e.payers_data) : null),
      });
      (e.splits || []).forEach(s => {
        flatSplits.push({
          expense_id: e.id,
          member_id: s.member_id || s.memberId,
          share: Number(s.share || 0),
        });
      });
    });

    const normSettlements = settlements.map(s => ({
      id: s.id,
      from_id: s.from_id || s.fromId,
      to_id: s.to_id || s.toId,
      amount: Number(s.amount || 0),
      status: s.status || 'confirmed',
      note: s.note || '',
      created_at: s.created_at || s.createdAt || '',
    }));

    const confirmed = normSettlements.filter(s => s.status === 'confirmed');
    const pending = normSettlements.filter(s => s.status === 'pending');
    const disputed = normSettlements.filter(s => s.status === 'disputed');
    const activeSettlements = [...confirmed, ...pending, ...disputed];

    const pre = calculateSimplifiedDebts(members, normExpenses, flatSplits, []);
    const post = calculateSimplifiedDebts(members, normExpenses, flatSplits, activeSettlements);

    // Per-member audit stats
    const stats = {};
    members.forEach(m => {
      stats[m.id] = {
        id: m.id,
        name: m.name,
        color: m.color || '#64748b',
        paid: 0,
        share: 0,
        sentActive: 0,
        recvActive: 0,
        preNet: pre.balances[m.id]?.balance || 0,
        postNet: post.balances[m.id]?.balance || 0,
        expensesPaid: [],
        splitsIn: [],
        settlements: [],
      };
    });

    // Raw pairwise direct expense attribution (consumer -> payer)
    const rawPairwise = {};
    expenses.forEach(e => {
      const payers = parsePayers(e);
      const totalExp = Number(e.amount || 0);
      payers.forEach(p => {
        if (stats[p.member_id]) {
          stats[p.member_id].paid += p.amount;
          stats[p.member_id].expensesPaid.push({ ...e, paidAmount: p.amount });
        }
      });
      (e.splits || []).forEach(s => {
        const mid = s.member_id || s.memberId;
        const share = Number(s.share || 0);
        if (stats[mid]) {
          stats[mid].share += share;
          stats[mid].splitsIn.push({ expense: e, share });
        }
        if (totalExp > 0.005 && share > 0.005) {
          payers.forEach(p => {
            if (p.member_id === mid || p.amount <= 0.005) return;
            const portion = Math.round(share * (p.amount / totalExp) * 100) / 100;
            if (portion <= 0.005) return;
            const key = `${mid}|${p.member_id}`;
            if (!rawPairwise[key]) rawPairwise[key] = { from: mid, to: p.member_id, amount: 0, items: [] };
            rawPairwise[key].amount = Math.round((rawPairwise[key].amount + portion) * 100) / 100;
            rawPairwise[key].items.push({ expense: e, share: portion });
          });
        }
      });
    });

    activeSettlements.forEach(s => {
      if (stats[s.from_id]) {
        stats[s.from_id].settlements.push({ ...s, dir: 'out' });
        stats[s.from_id].sentActive += s.amount;
      }
      if (stats[s.to_id]) {
        stats[s.to_id].settlements.push({ ...s, dir: 'in' });
        stats[s.to_id].recvActive += s.amount;
      }
    });

    Object.values(stats).forEach(st => {
      st.paid = Math.round(st.paid * 100) / 100;
      st.share = Math.round(st.share * 100) / 100;
      st.sentActive = Math.round(st.sentActive * 100) / 100;
      st.recvActive = Math.round(st.recvActive * 100) / 100;
    });

    const maxPreAbs = Math.max(
      ...Object.values(stats).map(st => Math.max(Math.abs(st.preNet), Math.abs(st.postNet))),
      1
    );

    const openTx = (transactions && transactions.length > 0)
      ? transactions.map(tx => ({ from: tx.from.id, to: tx.to.id, amount: Number(tx.amount || 0) }))
      : post.transactions.map(tx => ({ from: tx.from.id, to: tx.to.id, amount: tx.amount }));

    const preTx = pre.transactions.map(tx => ({ from: tx.from.id, to: tx.to.id, amount: tx.amount }));

    return {
      memberById,
      stats,
      rawPairwise,
      confirmed,
      pending,
      disputed,
      openTx,
      preTx,
      maxPreAbs,
    };
  }, [members, expenses, settlements, transactions]);

  const links = useMemo(() => {
    const out = [];
    if (mode === 'audit') {
      computed.confirmed.forEach(s => out.push({ from: s.from_id, to: s.to_id, amount: s.amount, kind: 'confirmed', raw: s }));
      computed.pending.forEach(s => out.push({ from: s.from_id, to: s.to_id, amount: s.amount, kind: 'pending', raw: s }));
      computed.disputed.forEach(s => out.push({ from: s.from_id, to: s.to_id, amount: s.amount, kind: 'disputed', raw: s }));
      computed.openTx.forEach(tx => out.push({ from: tx.from, to: tx.to, amount: tx.amount, kind: 'owed', raw: tx }));
    } else if (mode === 'remaining') {
      computed.pending.forEach(s => out.push({ from: s.from_id, to: s.to_id, amount: s.amount, kind: 'pending', raw: s }));
      computed.disputed.forEach(s => out.push({ from: s.from_id, to: s.to_id, amount: s.amount, kind: 'disputed', raw: s }));
      computed.openTx.forEach(tx => out.push({ from: tx.from, to: tx.to, amount: tx.amount, kind: 'owed', raw: tx }));
    } else {
      computed.preTx.forEach(tx => out.push({ from: tx.from, to: tx.to, amount: tx.amount, kind: 'planned', raw: tx }));
    }
    return out.filter(l => computed.memberById[l.from] && computed.memberById[l.to] && l.amount > 0.005);
  }, [mode, computed]);

  const actorInLinks = Boolean(actor?.id && links.some(l => l.from === actor.id || l.to === actor.id));
  const visibleLinks = useMemo(() => {
    const indexed = links.map((l, origIdx) => ({ ...l, origIdx }));
    if (focusMe && actorInLinks) {
      return indexed.filter(l => l.from === actor.id || l.to === actor.id);
    }
    return indexed;
  }, [links, focusMe, actorInLinks, actor?.id]);

  const sortedMemberOptions = useMemo(() => {
    return [...members].sort((a, b) => {
      if (actor?.id === a.id) return -1;
      if (actor?.id === b.id) return 1;
      return String(a.name || '').localeCompare(String(b.name || ''));
    });
  }, [members, actor?.id]);

  // Layout SVG bipartite graph
  const layout = useMemo(() => {
    const isNarrow = containerWidth < 520;
    const W = Math.max(320, Math.min(820, containerWidth));
    const padX = isNarrow ? Math.min(108, Math.round(W * 0.29)) : Math.min(156, Math.round(W * 0.23));
    const colW = isNarrow ? 11 : 13;
    const leftX = padX;
    const rightX = W - padX - colW;

    const leftTotals = {};
    const rightTotals = {};
    visibleLinks.forEach(l => {
      const w = l.amount;
      leftTotals[l.from] = (leftTotals[l.from] || 0) + w;
      rightTotals[l.to] = (rightTotals[l.to] || 0) + w;
    });

    const leftIds = Object.keys(leftTotals).sort((a, b) => (computed.stats[a]?.preNet || 0) - (computed.stats[b]?.preNet || 0));
    const rightIds = Object.keys(rightTotals).sort((a, b) => (computed.stats[b]?.preNet || 0) - (computed.stats[a]?.preNet || 0));

    const minNodeH = isNarrow ? 28 : 30;
    const gap = 9;
    const scaleH = Math.max(240, Math.max(leftIds.length, rightIds.length) * (minNodeH + 6));

    const buildCol = (ids, totals) => {
      const sum = Object.values(totals).reduce((a, b) => a + b, 0) || 1;
      const avail = Math.max(120, scaleH - gap * Math.max(0, ids.length - 1));
      const rawH = ids.map(id => Math.max(minNodeH, (totals[id] / sum) * avail));
      const totalH = rawH.reduce((a, b) => a + b, 0) + gap * Math.max(0, ids.length - 1) + 42;
      let y = 26;
      const map = {};
      ids.forEach((id, i) => {
        map[id] = { id, y, h: rawH[i], cursor: y };
        y += rawH[i] + gap;
      });
      return { ids, map, totalH };
    };

    const L = buildCol(leftIds, leftTotals);
    const R = buildCol(rightIds, rightTotals);
    const H = Math.max(L.totalH, R.totalH, 160);

    if (R.totalH < H) {
      const shift = (H - R.totalH) / 2;
      Object.values(R.map).forEach(n => { n.y += shift; n.cursor += shift; });
    }
    if (L.totalH < H) {
      const shift = (H - L.totalH) / 2;
      Object.values(L.map).forEach(n => { n.y += shift; n.cursor += shift; });
    }

    const sortedLinks = [...visibleLinks]
      .sort((a, b) => (R.map[a.to].y - R.map[b.to].y) || (L.map[a.from].y - L.map[b.from].y));
    const pillStops = [0.34, 0.50, 0.66];
    const bezierPt = (p0, p1, p2, p3, u) => {
      const mt = 1 - u;
      return mt * mt * mt * p0 + 3 * mt * mt * u * p1 + 3 * mt * u * u * p2 + u * u * u * p3;
    };

    const renderedLinks = sortedLinks.map((l, idx) => {
      const ln = L.map[l.from];
      const rn = R.map[l.to];
      const w = l.amount;
      const lh = Math.max(3, (w / leftTotals[l.from]) * ln.h);
      const rh = Math.max(3, (w / rightTotals[l.to]) * rn.h);
      const y0 = ln.cursor + lh / 2;
      const y1 = rn.cursor + rh / 2;
      ln.cursor += lh;
      rn.cursor += rh;
      const x0 = leftX + colW;
      const x1 = rightX;
      const cx = (x0 + x1) / 2;
      const u = sortedLinks.length > 4 ? pillStops[idx % pillStops.length] : 0.5;
      const mx = bezierPt(x0, cx, cx, x1, u);
      const my = bezierPt(y0, y0, y1, y1, u);
      const strokeW = Math.max(2.5, Math.min(lh, rh) * 0.86);
      return {
        ...l,
        path: `M ${x0} ${y0} C ${cx} ${y0}, ${cx} ${y1}, ${x1} ${y1}`,
        mx,
        my,
        strokeW,
      };
    });

    return { W, H, isNarrow, colW, leftX, rightX, L, R, renderedLinks };
  }, [visibleLinks, computed.stats, containerWidth]);

  const handleSelectMember = (id) => {
    setSelectedEdgeIdx(null);
    setSelectedMemberId(prev => (prev === id ? null : id));
    setDetailTab('settlements');
  };

  const handleSelectEdge = (origIdx) => {
    setSelectedMemberId(null);
    setSelectedEdgeIdx(prev => (prev === origIdx ? null : origIdx));
  };

  const selectedMemberStats = selectedMemberId ? computed.stats[selectedMemberId] : null;
  const selectedEdge = selectedEdgeIdx !== null ? links[selectedEdgeIdx] : null;

  if (!expenses || expenses.length === 0) {
    return (
      <div className="card" style={{ textAlign: 'center', padding: '28px 16px' }}>
        <div className="icon-badge is-round is-slate"><BarChartIcon size={20} /></div>
        <div style={{ fontWeight: 600, fontSize: '0.92rem' }}>{t('gp.flowEmptyTitle')}</div>
        <div style={{ fontSize: '0.8rem', color: 'var(--text-dim)', marginTop: 4 }}>{t('gp.flowEmptySub')}</div>
      </div>
    );
  }

  return (
    <div ref={wrapRef} className="mfa-root" data-testid="money-flow-audit">
      {/* #1 Bipartite Flow Card */}
      <div className="card mfa-card">
        <div className="mfa-head">
          <div>
            <div className="card-title" style={{ marginBottom: 2 }}>{t('gp.flowTitle')}</div>
            <div className="mfa-sub">{t('gp.flowSubtitle')}</div>
          </div>
          <div className="mfa-seg" role="tablist" aria-label={t('gp.flowTitle')}>
            <button
              type="button"
              className={mode === 'audit' ? 'active' : ''}
              onClick={() => { setMode('audit'); setSelectedEdgeIdx(null); }}
            >
              {t('gp.flowModeAudit')}
            </button>
            <button
              type="button"
              className={mode === 'remaining' ? 'active' : ''}
              onClick={() => { setMode('remaining'); setSelectedEdgeIdx(null); }}
            >
              {t('gp.flowModeRemaining')}
            </button>
            <button
              type="button"
              className={mode === 'pre' ? 'active' : ''}
              onClick={() => { setMode('pre'); setSelectedEdgeIdx(null); }}
            >
              {t('gp.flowModePre')}
            </button>
          </div>
        </div>

        <div className="mfa-legend">
          {mode === 'audit' && computed.confirmed.length > 0 && (
            <span className="mfa-legend-item">
              <span className="mfa-swatch" style={{ background: 'var(--green)', opacity: 0.65 }} />
              {t('gp.flowLegendConfirmed', { count: computed.confirmed.length })}
            </span>
          )}
          {(mode === 'audit' || mode === 'remaining') && computed.pending.length > 0 && (
            <span className="mfa-legend-item">
              <span className="mfa-swatch-dashed" style={{ borderColor: 'var(--mfa-amber-pill)' }} />
              {t('gp.flowLegendPending', { count: computed.pending.length })}
            </span>
          )}
          {(mode === 'audit' || mode === 'remaining') && computed.disputed.length > 0 && (
            <span className="mfa-legend-item">
              <span className="mfa-swatch-dashed" style={{ borderColor: 'var(--mfa-disputed-pill)' }} />
              {t('gp.flowLegendDisputed', { count: computed.disputed.length })}
            </span>
          )}
          {(mode === 'audit' || mode === 'remaining') && computed.openTx.length > 0 && (
            <span className="mfa-legend-item">
              <span className="mfa-swatch" style={{ background: 'var(--red)' }} />
              {t('gp.flowLegendOwed', { count: computed.openTx.length })}
            </span>
          )}
          {mode === 'pre' && (
            <span className="mfa-legend-item">
              <span className="mfa-swatch" style={{ background: 'var(--primary)', opacity: 0.65 }} />
              {t('gp.flowLegendPlanned', { count: computed.preTx.length })}
            </span>
          )}
          <span className="mfa-legend-hint">{t('gp.flowTapHint')}</span>
        </div>

        <div className="mfa-controls-row">
          <select
            className="form-input"
            data-testid="flow-member-select"
            aria-label={t('gp.flowInspectPlaceholder')}
            style={{ width: 'auto', minWidth: 170, maxWidth: 280, padding: '5px 10px', fontSize: '0.78rem' }}
            value={selectedMemberId || ''}
            onChange={e => {
              const val = e.target.value;
              setSelectedEdgeIdx(null);
              setSelectedMemberId(val || null);
              setDetailTab('settlements');
            }}
          >
            <option value="">{t('gp.flowInspectPlaceholder')}</option>
            {sortedMemberOptions.map(m => (
              <option key={m.id} value={m.id}>
                {m.name}{actor?.id === m.id ? ` ${t('gp.youTag')}` : ''} ({fmtSigned(computed.stats[m.id]?.postNet || 0)})
              </option>
            ))}
          </select>
          {actorInLinks && links.length > 8 && (
            <button
              type="button"
              className={`btn btn-xs ${focusMe ? 'btn-primary' : 'btn-secondary'}`}
              style={{ width: 'auto' }}
              data-testid="flow-focus-me"
              aria-pressed={focusMe}
              onClick={() => { setFocusMe(v => !v); setSelectedEdgeIdx(null); }}
            >
              {t('gp.flowFocusMe')}
            </button>
          )}
          {baseCurrency !== DEFAULT_CURRENCY && (
            <span style={{ marginLeft: 'auto', fontSize: '0.74rem', color: 'var(--text-muted)' }}>
              {t('gp.flowBaseCurrencyNote', { currency: baseCurrency })}
            </span>
          )}
        </div>

        {layout.renderedLinks.length === 0 ? (
          <div className="all-settled" style={{ padding: '22px 12px', margin: 0 }}>
            <span className="icon-badge is-round is-green"><FilledCheckCircleIcon size={24} /></span>
            <h3>{t('gp.allSettledTitle')}</h3>
            <p>{t('gp.flowNoOpenHint')}</p>
          </div>
        ) : (
          <div className="mfa-svg-wrap">
            <svg
              viewBox={`0 0 ${layout.W} ${layout.H}`}
              width="100%"
              style={{ maxWidth: layout.W, margin: '0 auto', display: 'block', userSelect: 'none' }}
              role="img"
              aria-label={t('gp.flowTitle')}
            >
              <text x={layout.leftX} y="14" textAnchor="end" fontSize="10" fontWeight="700" fill="var(--text-dim)" letterSpacing="0.04em">
                {t('gp.flowDebtors')}
              </text>
              <text x={layout.rightX + layout.colW} y="14" textAnchor="start" fontSize="10" fontWeight="700" fill="var(--text-dim)" letterSpacing="0.04em">
                {t('gp.flowCreditors')}
              </text>

              {/* Ribbons */}
              {layout.renderedLinks.map((l) => {
                const isHit = (selectedMemberId && (l.from === selectedMemberId || l.to === selectedMemberId))
                  || (selectedEdgeIdx === l.origIdx);
                const dimmed = (selectedMemberId !== null || selectedEdgeIdx !== null) && !isHit;

                let color = 'var(--green)';
                let dash;
                let opacity = dimmed ? 0.10 : (isHit ? 0.85 : 0.40);
                if (l.kind === 'owed') { color = 'var(--red)'; opacity = dimmed ? 0.14 : 0.88; }
                else if (l.kind === 'pending') { color = 'var(--mfa-amber-pill)'; dash = '5 3'; opacity = dimmed ? 0.14 : 0.88; }
                else if (l.kind === 'disputed') { color = 'var(--mfa-disputed-pill)'; dash = '6 4'; opacity = dimmed ? 0.14 : 0.92; }
                else if (l.kind === 'planned') { color = 'var(--primary)'; opacity = dimmed ? 0.12 : 0.46; }

                const showPill = layout.renderedLinks.length > 10
                  ? (isHit || hoveredEdgeIdx === l.origIdx)
                  : (l.kind === 'owed' || l.kind === 'pending' || l.kind === 'disputed'
                    || isHit || hoveredEdgeIdx === l.origIdx || layout.renderedLinks.length <= 4);
                const hasIcon = l.kind === 'disputed' || l.kind === 'pending';
                const tag = fmt(l.amount);
                const pillBg = l.kind === 'owed'
                  ? 'var(--mfa-red-pill)'
                  : l.kind === 'pending'
                    ? 'var(--mfa-amber-pill)'
                    : l.kind === 'disputed'
                      ? 'var(--mfa-disputed-pill)'
                      : l.kind === 'planned'
                        ? 'var(--primary)'
                        : 'var(--mfa-green-pill)';
                const pillFg = l.kind === 'planned' ? 'var(--primary-fg)' : 'var(--mfa-pill-fg)';
                const tw = Math.max(48, tag.length * 6.5 + 14 + (hasIcon ? 14 : 0));

                return (
                  <g key={`${l.kind}-${l.origIdx}`}>
                    <path
                      d={l.path}
                      fill="none"
                      stroke={color}
                      strokeWidth={l.strokeW.toFixed(1)}
                      strokeOpacity={opacity}
                      strokeDasharray={dash}
                      className="mfa-link"
                      onClick={() => handleSelectEdge(l.origIdx)}
                      onMouseEnter={() => setHoveredEdgeIdx(l.origIdx)}
                      onMouseLeave={() => setHoveredEdgeIdx(prev => (prev === l.origIdx ? null : prev))}
                    />
                    {showPill && !dimmed && (
                      <g style={{ pointerEvents: 'none' }}>
                        <rect x={l.mx - tw / 2} y={l.my - 10} width={tw} height="20" rx="10" fill={pillBg} />
                        {l.kind === 'disputed' && (
                          <g transform={`translate(${l.mx - tw / 2 + 6}, ${l.my - 5}) scale(${10 / 24})`} fill="none" stroke={pillFg} strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
                            <path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z" />
                            <path d="M12 9v4" />
                            <path d="M12 17h.01" />
                          </g>
                        )}
                        {l.kind === 'pending' && (
                          <g transform={`translate(${l.mx - tw / 2 + 6}, ${l.my - 5}) scale(${10 / 24})`} fill="none" stroke={pillFg} strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
                            <circle cx="12" cy="12" r="9.5" />
                            <path d="M12 7v5l3 2" />
                          </g>
                        )}
                        <text x={hasIcon ? l.mx + 6 : l.mx} y={l.my + 3.5} textAnchor="middle" fill={pillFg} fontSize="10" fontWeight="700">
                          {tag}
                        </text>
                      </g>
                    )}
                  </g>
                );
              })}

              {/* Left (Debtor) & Right (Creditor) Nodes */}
              {[
                { col: layout.L, x: layout.leftX, side: 'left' },
                { col: layout.R, x: layout.rightX, side: 'right' },
              ].map(({ col, x, side }) =>
                col.ids.map(id => {
                  const n = col.map[id];
                  const m = computed.memberById[id];
                  const st = computed.stats[id];
                  const isSel = selectedMemberId === id;
                  const connected = !selectedMemberId
                    || isSel
                    || visibleLinks.some(l => (l.from === selectedMemberId && l.to === id) || (l.to === selectedMemberId && l.from === id));
                  const fill = side === 'left'
                    ? (st.postNet < -0.005 ? 'var(--red)' : '#94a3b8')
                    : (st.postNet > 0.005 ? 'var(--green)' : '#94a3b8');
                  const lx = side === 'left' ? x - 7 : x + layout.colW + 7;
                  const anchor = side === 'left' ? 'end' : 'start';
                  const isActor = actor?.id === id;
                  const isSettledNode = mode !== 'pre' && Math.abs(st.postNet) < 0.01;
                  const maxLabelUnits = layout.isNarrow ? 8.5 : 13;
                  const clipLabel = (str) => {
                    const s = String(str || '');
                    let units = 0;
                    let out = '';
                    for (const ch of s) {
                      const w = ch.charCodeAt(0) > 127 ? 1.75 : 1;
                      if (units + w > maxLabelUnits) return out.slice(0, Math.max(1, out.length - (w > 1 ? 0 : 1))) + '…';
                      units += w;
                      out += ch;
                    }
                    return out;
                  };
                  const nameLabel = (isActor ? '★ ' : '') + clipLabel(m.name);
                  const subLabel = mode === 'pre'
                    ? fmtSigned(st.preNet)
                    : isSettledNode
                      ? fmt(Math.abs(st.preNet))
                      : fmtSigned(st.postNet);
                  const subTextX = isSettledNode ? (side === 'left' ? lx - 11 : lx + 11) : lx;

                  return (
                    <g
                      key={`${side}-${id}`}
                      className="mfa-node"
                      opacity={connected ? 1 : 0.28}
                      onClick={() => handleSelectMember(id)}
                      data-testid={`flow-node-${id}`}
                    >
                      <rect
                        x={x}
                        y={n.y}
                        width={layout.colW}
                        height={n.h}
                        rx="4"
                        fill={fill}
                        stroke={isSel ? 'var(--primary)' : 'none'}
                        strokeWidth="2.5"
                      />
                      <text
                        x={lx}
                        y={n.y + n.h / 2 - 2}
                        textAnchor={anchor}
                        fontSize={layout.isNarrow ? 11 : 12.5}
                        fontWeight="700"
                        fill="var(--text)"
                      >
                        {nameLabel}
                      </text>
                      {isSettledNode && (
                        <g
                          transform={`translate(${side === 'left' ? lx - 9 : lx}, ${n.y + n.h / 2 + 2.5}) scale(${9 / 24})`}
                          fill="none"
                          stroke="var(--green)"
                          strokeWidth="3"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        >
                          <path d="M20 6 9 17l-5-5" />
                        </g>
                      )}
                      <text
                        x={subTextX}
                        y={n.y + n.h / 2 + 10.5}
                        textAnchor={anchor}
                        fontSize="9.8"
                        fontWeight="600"
                        fill={
                          mode !== 'pre' && Math.abs(st.postNet) > 0.005
                            ? (st.postNet > 0 ? 'var(--green)' : 'var(--red)')
                            : 'var(--text-dim)'
                        }
                      >
                        {subLabel}
                      </text>
                    </g>
                  );
                })
              )}
            </svg>
          </div>
        )}
      </div>

      {/* #4 On-Click Person Audit Breakdown */}
      {selectedMemberStats && (() => {
        const st = selectedMemberStats;
        const settNet = Math.round((st.sentActive - st.recvActive) * 100) / 100;
        const preW = (Math.abs(st.preNet) / computed.maxPreAbs) * 48;
        const postW = (Math.abs(st.postNet) / computed.maxPreAbs) * 48;
        const prePos = st.preNet >= 0;
        const postPos = st.postNet >= 0;

        return (
          <div className="card mfa-inspector" data-testid="flow-person-breakdown">
            <div className="mfa-inspector-head">
              <div className="mfa-inspector-title">
                <span className="mfa-avatar" style={{ background: st.color }}>{initialsOf(st.name)}</span>
                <div>
                  <div style={{ fontWeight: 700, fontSize: '0.94rem' }}>
                    {st.name}
                    {coveredByHead[st.id] && (
                      <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)', fontWeight: 400, marginLeft: 6 }}>
                        ({coveredByHead[st.id]})
                      </span>
                    )}
                  </div>
                  <div style={{ fontSize: '0.74rem', color: 'var(--text-dim)' }}>
                    {Math.abs(st.postNet) < 0.01 ? t('gp.flowSettledUp') : (st.postNet > 0 ? t('gp.flowStillOwed', { amount: fmt(st.postNet) }) : t('gp.flowStillOwes', { amount: fmt(st.postNet) }))}
                  </div>
                </div>
              </div>
              <button type="button" className="btn btn-secondary btn-xs" style={{ width: 'auto' }} onClick={() => setSelectedMemberId(null)}>
                {t('common.close')}
              </button>
            </div>

            {/* #4 Diverging Balance Bar (Pre-settlement ghost + Current open solid) */}
            <div className="mfa-div-wrap">
              <div className="mfa-div-labels">
                <span>{t('gp.flowPreNet')}: <strong>{fmtSigned(st.preNet)}</strong></span>
                <span>{t('gp.flowCurrentNet')}: <strong className={st.postNet > 0.005 ? 'balance-positive' : st.postNet < -0.005 ? 'balance-negative' : 'balance-zero'}>{fmtSigned(st.postNet)}</strong></span>
              </div>
              <div className="mfa-div-track">
                <div className="mfa-div-zero" />
                {Math.abs(st.preNet) > 0.005 && (
                  <div
                    className="mfa-div-ghost"
                    style={{
                      [prePos ? 'left' : 'right']: '50%',
                      width: `${Math.max(1.5, preW).toFixed(1)}%`,
                      background: prePos ? 'var(--green)' : 'var(--red)',
                    }}
                  />
                )}
                {Math.abs(st.postNet) > 0.005 && (
                  <div
                    className="mfa-div-solid"
                    style={{
                      [postPos ? 'left' : 'right']: '50%',
                      width: `${Math.max(2, postW).toFixed(1)}%`,
                      background: postPos ? 'var(--green)' : 'var(--red)',
                    }}
                  />
                )}
              </div>
            </div>

            {/* #4 Reconciliation Waterfall Equation */}
            <div className="mfa-wf-eq">
              <div className="mfa-wf-step">
                <span>{t('gp.flowPaidOut')}</span>
                <strong className="balance-positive">+{fmt(st.paid)}</strong>
              </div>
              <span className="mfa-wf-op">−</span>
              <div className="mfa-wf-step">
                <span>{t('gp.flowFairShare')}</span>
                <strong className="balance-negative">{fmt(st.share)}</strong>
              </div>
              <span className="mfa-wf-op">=</span>
              <div className="mfa-wf-step">
                <span>{t('gp.flowTripNet')}</span>
                <strong className={st.preNet >= 0 ? 'balance-positive' : 'balance-negative'}>{fmtSigned(st.preNet)}</strong>
              </div>
              <span className="mfa-wf-op">{settNet >= 0 ? '+' : '−'}</span>
              <div className="mfa-wf-step">
                <span>{t('gp.flowSettledAmt')}</span>
                <strong>{fmt(Math.abs(settNet))}</strong>
              </div>
              <span className="mfa-wf-op">=</span>
              <div className="mfa-wf-step mfa-wf-step-final">
                <span>{t('gp.flowCurrentNet')}</span>
                <strong className={st.postNet > 0.005 ? 'balance-positive' : st.postNet < -0.005 ? 'balance-negative' : 'balance-zero'}>
                  {fmtSigned(st.postNet)}
                </strong>
              </div>
            </div>

            {/* Detail Sub-tabs */}
            <div className="sub-seg" role="tablist" style={{ marginBottom: 10 }}>
              <button
                type="button"
                role="tab"
                aria-selected={detailTab === 'settlements'}
                className={detailTab === 'settlements' ? 'active' : ''}
                onClick={() => setDetailTab('settlements')}
              >
                {t('gp.flowTabSettlements', { count: st.settlements.length })}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={detailTab === 'paid'}
                className={detailTab === 'paid' ? 'active' : ''}
                onClick={() => setDetailTab('paid')}
              >
                {t('gp.flowTabPaid', { count: st.expensesPaid.length })}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={detailTab === 'shared'}
                className={detailTab === 'shared' ? 'active' : ''}
                onClick={() => setDetailTab('shared')}
              >
                {t('gp.flowTabShared', { count: st.splitsIn.length })}
              </button>
            </div>

            <div className="mfa-audit-list">
              {detailTab === 'settlements' && (
                st.settlements.length === 0 ? (
                  <div className="mfa-empty-row">{t('gp.flowNoSettlements')}</div>
                ) : (
                  st.settlements.map((s, idx) => (
                    <div key={s.id || idx} className="mfa-audit-row">
                      <div className="mfa-audit-main">
                        <div className="mfa-audit-title">
                          {computed.memberById[s.from_id]?.name || '?'} → {computed.memberById[s.to_id]?.name || '?'}
                        </div>
                        <div className="mfa-audit-sub">
                          {s.created_at ? String(s.created_at).slice(0, 10) : ''}
                          {' '}
                          <span className={`mfa-badge mfa-badge-${s.status}`}>{s.status === 'pending' ? t('gp.settleStatusPending') : s.status === 'confirmed' ? t('gp.settleStatusConfirmed') : s.status === 'disputed' ? t('gp.settleStatusDisputed') : s.status}</span>
                          {s.note ? ` · ${s.note}` : ''}
                        </div>
                      </div>
                      <div className={`mfa-audit-amt ${s.status === 'disputed' ? 'mfa-warn' : ''}`}>
                        {fmt(s.amount)}
                      </div>
                    </div>
                  ))
                )
              )}

              {detailTab === 'paid' && (
                st.expensesPaid.length === 0 ? (
                  <div className="mfa-empty-row">{t('gp.flowNoPaid')}</div>
                ) : (
                  st.expensesPaid.map((e, idx) => (
                    <div key={e.id || idx} className="mfa-audit-row">
                      <div className="mfa-audit-main">
                        <div className="mfa-audit-title">{e.description || t('gp.untitledExpense')}</div>
                        <div className="mfa-audit-sub">{e.date || ''}{e.category ? ` · ${t(`cat.${e.category}`) !== `cat.${e.category}` ? t(`cat.${e.category}`) : e.category}` : ''}</div>
                      </div>
                      <div className="mfa-audit-amt balance-positive">+{fmt(e.paidAmount)}</div>
                    </div>
                  ))
                )
              )}

              {detailTab === 'shared' && (
                st.splitsIn.length === 0 ? (
                  <div className="mfa-empty-row">{t('gp.flowNoShared')}</div>
                ) : (
                  st.splitsIn.map((item, idx) => {
                    const payerNames = parsePayers(item.expense)
                      .map(p => computed.memberById[p.member_id]?.name)
                      .filter(Boolean)
                      .join(', ');
                    return (
                      <div key={`${item.expense.id}-${idx}`} className="mfa-audit-row">
                        <div className="mfa-audit-main">
                          <div className="mfa-audit-title">{item.expense.description || t('gp.untitledExpense')}</div>
                          <div className="mfa-audit-sub">
                            {item.expense.date || ''}{payerNames ? ` · ${t('gp.flowPaidBy', { name: payerNames })}` : ''}
                          </div>
                        </div>
                        <div className="mfa-audit-amt balance-negative">−{fmt(item.share)}</div>
                      </div>
                    );
                  })
                )
              )}
            </div>
          </div>
        );
      })()}

      {/* On-Click Edge / Pair Audit Card */}
      {selectedEdge && (() => {
        const fromM = computed.memberById[selectedEdge.from];
        const toM = computed.memberById[selectedEdge.to];
        const rp = computed.rawPairwise[`${selectedEdge.from}|${selectedEdge.to}`];
        const revRp = computed.rawPairwise[`${selectedEdge.to}|${selectedEdge.from}`];
        const directNet = Math.round(((rp?.amount || 0) - (revRp?.amount || 0)) * 100) / 100;

        return (
          <div className="card mfa-inspector" data-testid="flow-edge-breakdown">
            <div className="mfa-inspector-head">
              <div className="mfa-inspector-title">
                <span style={{ fontWeight: 700, fontSize: '0.92rem' }}>
                  {fromM?.name} → {toM?.name} · {fmt(selectedEdge.amount)}
                </span>
                <span className={`mfa-badge mfa-badge-${selectedEdge.kind}`}>{
                  selectedEdge.kind === 'pending' ? t('gp.settleStatusPending')
                    : selectedEdge.kind === 'confirmed' ? t('gp.settleStatusConfirmed')
                      : selectedEdge.kind === 'disputed' ? t('gp.settleStatusDisputed')
                        : selectedEdge.kind === 'owed' ? t('gp.flowEdgeOwed')
                          : selectedEdge.kind === 'planned' ? t('gp.flowEdgePlanned')
                            : selectedEdge.kind
                }</span>
              </div>
              <button type="button" className="btn btn-secondary btn-xs" style={{ width: 'auto' }} onClick={() => setSelectedEdgeIdx(null)}>
                {t('common.close')}
              </button>
            </div>
            <div className="mfa-edge-why">
              {selectedEdge.kind === 'disputed'
                ? t('gp.flowEdgeDisputedNote')
                : selectedEdge.kind === 'pending'
                  ? t('gp.flowEdgePendingNote')
                  : t('gp.flowEdgeDirectNote', {
                      from: fromM?.name || '?',
                      to: toM?.name || '?',
                      direct: fmtSigned(directNet),
                    })}
            </div>
            <div className="mfa-edge-actions">
              <button type="button" className="btn btn-secondary btn-xs" style={{ width: 'auto' }} onClick={() => handleSelectMember(selectedEdge.from)}>
                {t('gp.flowInspectMember', { name: fromM?.name || '?' })}
              </button>
              <button type="button" className="btn btn-secondary btn-xs" style={{ width: 'auto' }} onClick={() => handleSelectMember(selectedEdge.to)}>
                {t('gp.flowInspectMember', { name: toM?.name || '?' })}
              </button>
            </div>
            {rp && rp.items.length > 0 && (
              <div className="mfa-audit-list" style={{ marginTop: 8 }}>
                {rp.items.map((it, idx) => (
                  <div key={`${it.expense.id}-${idx}`} className="mfa-audit-row">
                    <div className="mfa-audit-main">
                      <div className="mfa-audit-title">{it.expense.description || t('gp.untitledExpense')}</div>
                      <div className="mfa-audit-sub">
                        {it.expense.date || ''} · {t('gp.flowPaidBy', { name: toM?.name || '?' })} ({fmt(it.expense.amount)})
                      </div>
                    </div>
                    <div className="mfa-audit-amt">{fmt(it.share)}</div>
                  </div>
                ))}
              </div>
            )}
          </div>
        );
      })()}
    </div>
  );
}
