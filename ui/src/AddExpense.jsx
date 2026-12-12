import { useState, useMemo, useEffect, useRef } from 'react';
import { CATEGORY_MAP } from '@splitdumb/core/categories';
import { applySubgroupHeads, parseAmountExpression } from '@splitdumb/core/splits';
import { CURRENCIES, DEFAULT_CURRENCY, formatMoney, getCurrencySymbol } from '@splitdumb/core/currencies';
import NumberInput from './NumberInput';
import { useI18n } from './i18n';

function scalePayerAmounts(rawPayers, factor, targetTotal) {
  if (!Array.isArray(rawPayers) || rawPayers.length === 0) return [];
  const scaled = rawPayers.map(p => ({
    member_id: p.member_id,
    amount: Math.round((parseFloat(p.amount) || 0) * factor * 100) / 100,
  }));
  if (Number.isFinite(targetTotal) && targetTotal > 0) {
    const sum = scaled.reduce((s, p) => s + p.amount, 0);
    const remCents = Math.round((targetTotal - sum) * 100);
    if (remCents !== 0) {
      let maxIdx = 0;
      for (let i = 1; i < scaled.length; i++) {
        if (scaled[i].amount > scaled[maxIdx].amount) maxIdx = i;
      }
      scaled[maxIdx].amount = Math.round((scaled[maxIdx].amount + remCents / 100) * 100) / 100;
    }
  }
  return scaled;
}

function parsePayersForExpense(expense, baseCurrency) {
  let raw = [];
  if (expense && expense.payers_data) {
    try { raw = JSON.parse(expense.payers_data); } catch { raw = []; }
  } else if (expense && expense.payersData) {
    raw = Array.isArray(expense.payersData) ? expense.payersData : [];
  }
  if (!Array.isArray(raw) || raw.length === 0) return [];
  const isForeign = Boolean(expense?.currency && expense.currency !== baseCurrency && Number(expense.exchange_rate) > 0);
  if (isForeign) {
    return scalePayerAmounts(raw, 1 / Number(expense.exchange_rate), Number(expense.original_amount));
  }
  return raw;
}

/**
 * Shared AddExpense — pure React, receives data and callbacks as props.
 *
 * Props:
 *   - members: array of { id, name, color }
 *   - expense: null for new, or expense object for editing
 *   - adapter: { addExpense: async (data) => expense, editExpense: async (id, data) => expense }
 *   - features: { attachments: bool, multiPayer: bool }
 *   - onClose: () => void
 *   - onSaved: () => void
 *   - AttachmentManager: React component (optional, for server app only)
 *   - attachmentProps: object (optional, passed to AttachmentManager)
 */
function AddExpense({ members, subgroups = [], baseCurrency = DEFAULT_CURRENCY, currencyMode = 'fixed', expense, isDuplicate = false, adapter, features = {}, actor, onClose, onSaved, AttachmentManager, attachmentProps }) {
  const { t } = useI18n();
  const isEditing = !!expense && !isDuplicate;
  const allowCurrencySwitch = currencyMode === 'variable' || (!isDuplicate && Boolean(expense?.currency && expense.currency !== baseCurrency));
  const [description, setDescription] = useState(expense?.description || '');
  const [currency, setCurrency] = useState(() => (allowCurrencySwitch && expense?.currency ? expense.currency : baseCurrency));
  const [exchangeRate, setExchangeRate] = useState(() => (allowCurrencySwitch && expense?.exchange_rate != null ? String(expense.exchange_rate) : ''));
  const [fetchingRate, setFetchingRate] = useState(false);
  const [rateError, setRateError] = useState('');
  const [amount, setAmount] = useState(() => {
    if (allowCurrencySwitch && expense?.currency && expense.currency !== baseCurrency && expense.original_amount != null) {
      return String(expense.original_amount);
    }
    return expense?.amount?.toString() || '';
  });
  const [payerId, setPayerId] = useState(expense?.payer_id || expense?.payerId || actor?.id || members?.[0]?.id || '');
  const [splitType, setSplitType] = useState(expense?.split_type || expense?.splitType || 'equal');
  const [includePayer, setIncludePayer] = useState(() => {
    if (!expense) return true;
    const payerInSplits = expense.splits?.some(s => (s.member_id || s.memberId) === (expense.payer_id || expense.payerId));
    return payerInSplits !== false;
  });
  const [splitAmong, setSplitAmong] = useState(() => {
    if (expense) {
      if (expense.subgroup_data) {
        try {
          const parsed = typeof expense.subgroup_data === 'string' ? JSON.parse(expense.subgroup_data) : expense.subgroup_data;
          if (Array.isArray(parsed.raw_members) && parsed.raw_members.length > 0) return parsed.raw_members;
        } catch {}
      }
      return expense.splits?.map(s => s.member_id || s.memberId) || [];
    }
    return members?.map(m => m.id) || [];
  });
  const [activeHeadSubgroupIds, setActiveHeadSubgroupIds] = useState(() => {
    if (expense?.subgroup_data) {
      try {
        const parsed = typeof expense.subgroup_data === 'string' ? JSON.parse(expense.subgroup_data) : expense.subgroup_data;
        if (Array.isArray(parsed.head_subgroup_ids)) return parsed.head_subgroup_ids;
      } catch {}
    }
    if (expense) return [];
    return (subgroups || []).filter(sg => Array.isArray(sg.head_ids) && sg.head_ids.length > 0).map(sg => sg.id);
  });
  const [itemizedItems, setItemizedItems] = useState(() => {
    if (expense && (expense.split_type === 'itemized' || expense.splitType === 'itemized') && expense.itemized_data) {
      try {
        const parsed = typeof expense.itemized_data === 'string' ? JSON.parse(expense.itemized_data) : expense.itemized_data;
        if (parsed?.items) return Object.fromEntries(Object.entries(parsed.items).map(([k, v]) => [k, String(v)]));
      } catch {}
    }
    return {};
  });
  const [taxMode, setTaxMode] = useState(() => {
    if (expense && (expense.split_type === 'itemized' || expense.splitType === 'itemized') && expense.itemized_data) {
      try {
        const parsed = typeof expense.itemized_data === 'string' ? JSON.parse(expense.itemized_data) : expense.itemized_data;
        if (parsed?.tax_mode === 'amt') return 'amt';
      } catch {}
    }
    return 'pct';
  });
  const [taxRate, setTaxRate] = useState(() => {
    if (expense && (expense.split_type === 'itemized' || expense.splitType === 'itemized') && expense.itemized_data) {
      try {
        const parsed = typeof expense.itemized_data === 'string' ? JSON.parse(expense.itemized_data) : expense.itemized_data;
        if (parsed?.tax_rate !== undefined) return String(parsed.tax_rate);
      } catch {}
    }
    return '';
  });
  const [taxAmount, setTaxAmount] = useState(() => {
    if (expense && (expense.split_type === 'itemized' || expense.splitType === 'itemized') && expense.itemized_data) {
      try {
        const parsed = typeof expense.itemized_data === 'string' ? JSON.parse(expense.itemized_data) : expense.itemized_data;
        if (parsed?.tax_amount !== undefined) return String(parsed.tax_amount);
      } catch {}
    }
    return '';
  });
  const [tipMode, setTipMode] = useState(() => {
    if (expense && (expense.split_type === 'itemized' || expense.splitType === 'itemized') && expense.itemized_data) {
      try {
        const parsed = typeof expense.itemized_data === 'string' ? JSON.parse(expense.itemized_data) : expense.itemized_data;
        if (parsed?.tip_mode === 'amt') return 'amt';
      } catch {}
    }
    return 'pct';
  });
  const [tipRate, setTipRate] = useState(() => {
    if (expense && (expense.split_type === 'itemized' || expense.splitType === 'itemized') && expense.itemized_data) {
      try {
        const parsed = typeof expense.itemized_data === 'string' ? JSON.parse(expense.itemized_data) : expense.itemized_data;
        if (parsed?.tip_rate !== undefined) return String(parsed.tip_rate);
      } catch {}
    }
    return '';
  });
  const [tipAmount, setTipAmount] = useState(() => {
    if (expense && (expense.split_type === 'itemized' || expense.splitType === 'itemized') && expense.itemized_data) {
      try {
        const parsed = typeof expense.itemized_data === 'string' ? JSON.parse(expense.itemized_data) : expense.itemized_data;
        if (parsed?.tip_amount !== undefined) return String(parsed.tip_amount);
      } catch {}
    }
    return '';
  });
  const [sharedItems, setSharedItems] = useState(() => {
    if (expense && (expense.split_type === 'itemized' || expense.splitType === 'itemized') && expense.itemized_data) {
      try {
        const parsed = typeof expense.itemized_data === 'string' ? JSON.parse(expense.itemized_data) : expense.itemized_data;
        if (Array.isArray(parsed?.shared_items)) {
          return parsed.shared_items.map(si => ({
            label: si.label || '',
            amount: si.amount !== undefined ? String(si.amount) : '',
            member_ids: Array.isArray(si.member_ids) ? si.member_ids : [],
          }));
        }
      } catch {}
    }
    return [];
  });
  const [showDetails, setShowDetails] = useState(() => (
    Boolean(isEditing && (expense?.notes || expense?.attachment_count > 0))
  ));
  const [exactAmounts, setExactAmounts] = useState(
    expense && (expense.split_type === 'exact' || expense.splitType === 'exact')
      ? Object.fromEntries(expense.splits?.map(s => [s.member_id || s.memberId, s.share.toString()])) || {}
      : {}
  );
  const [percentages, setPercentages] = useState(
    expense && (expense.split_type === 'percentage' || expense.splitType === 'percentage')
      ? Object.fromEntries(expense.splits?.map(s => [s.member_id || s.memberId, ((s.share / expense.amount) * 100).toFixed(1)])) || {}
      : {}
  );
  const [sharesInput, setSharesInput] = useState(() => {
    if (expense && (expense.split_type === 'shares' || expense.splitType === 'shares')) {
      if (expense.shares_data) {
        try {
          const parsed = typeof expense.shares_data === 'string' ? JSON.parse(expense.shares_data) : expense.shares_data;
          return Object.fromEntries(Object.entries(parsed).map(([k, v]) => [k, String(v)]));
        } catch {}
      }
      if (expense.sharesData) {
        return Object.fromEntries(Object.entries(expense.sharesData).map(([k, v]) => [k, String(v)]));
      }
      const shareAmounts = expense.splits?.map(s => s.share) || [];
      if (shareAmounts.length > 0) {
        const amounts = shareAmounts.map(a => Math.round(a * 100));
        const calcGcd = amounts.reduce((g, v) => {
          while (v) { [g, v] = [v, g % v]; }
          return g;
        });
        return Object.fromEntries(expense.splits.map((s, i) => [s.member_id || s.memberId, String(Math.round(amounts[i] / calcGcd))]));
      }
      return Object.fromEntries(expense.splits?.map(s => [s.member_id || s.memberId, '1']) || {});
    }
    return Object.fromEntries(members?.map(m => [m.id, '1']) || []);
  });

  // Nights state
  const storedMode = useMemo(() => {
    if (!expense || (expense.split_type !== 'nights' && expense.splitType !== 'nights')) return 'dates';
    if (expense.date_range_start || expense.dateRangeStart) return 'dates';
    const nd = expense.nights_data || expense.nightsData;
    if (nd) {
      try {
        const parsed = typeof nd === 'string' ? JSON.parse(nd) : nd;
        if (parsed._mode === 'count') return 'count';
      } catch {}
    }
    return 'dates';
  }, [expense]);

  const storedCalcMethod = useMemo(() => {
    if (!expense || (expense.split_type !== 'nights' && expense.splitType !== 'nights')) return 'proportional';
    const nd = expense.nights_data || expense.nightsData;
    if (nd) {
      try {
        const parsed = typeof nd === 'string' ? JSON.parse(nd) : nd;
        if (parsed._calc === 'daily') return 'daily';
      } catch {}
    }
    return 'proportional';
  }, [expense]);

  const [nightsMode, setNightsMode] = useState(storedMode);
  const [calcMethod, setCalcMethod] = useState(storedCalcMethod);
  const [dateRangeStart, setDateRangeStart] = useState(expense?.date_range_start || expense?.dateRangeStart || '');
  const [dateRangeEnd, setDateRangeEnd] = useState(expense?.date_range_end || expense?.dateRangeEnd || '');
  const [numNights, setNumNights] = useState(() => {
    if (!expense || (expense.split_type !== 'nights' && expense.splitType !== 'nights')) return '';
    if (expense.date_range_start || expense.dateRangeStart) return '';
    const nd = expense.nights_data || expense.nightsData;
    if (nd) {
      const parsed = typeof nd === 'string' ? JSON.parse(nd) : nd;
      return parsed._num_nights || '';
    }
    return '';
  });
  const [daysInput, setDaysInput] = useState(() => {
    if (expense && (expense.split_type === 'nights' || expense.splitType === 'nights')) {
      const nd = expense.nights_data || expense.nightsData;
      if (nd) {
        const parsed = typeof nd === 'string' ? JSON.parse(nd) : nd;
        const { _num_nights, _mode, _calc, ...clean } = parsed;
        return clean;
      }
    }
    return {};
  });
  const [date, setDate] = useState((!isDuplicate && expense?.date) || new Date().toISOString().split('T')[0]);
  const [category, setCategory] = useState(expense?.category || '');
  const [notes, setNotes] = useState(expense?.notes || '');

  // Multi-payer state
  const [payers, setPayers] = useState(() => parsePayersForExpense(expense, baseCurrency));
  const rateReqRef = useRef(0);

  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const [pendingFiles, setPendingFiles] = useState([]);
  const [uploadingReceipts, setUploadingReceipts] = useState(false);

  // Track which expense ID we've synced to; initialize to current expense ID so mount doesn't clobber initial state
  const [syncedExpenseId, setSyncedExpenseId] = useState(expense?.id || null);

  useEffect(() => {
    const currentId = expense?.id || null;
    if (currentId === syncedExpenseId) return;
    setSyncedExpenseId(currentId);

    if (!expense) {
      setDescription('');
      setCurrency(baseCurrency);
      setExchangeRate('');
      setRateError('');
      setAmount('');
      setPayerId(members?.[0]?.id || '');
      setSplitType('equal');
      setIncludePayer(true);
      setSplitAmong(members?.map(m => m.id) || []);
      setExactAmounts({});
      setPercentages({});
      setItemizedItems({});
      setTaxMode('pct');
      setTaxRate('');
      setTaxAmount('');
      setTipMode('pct');
      setTipRate('');
      setTipAmount('');
      setSharedItems([]);
      setActiveHeadSubgroupIds(
        (subgroups || []).filter(sg => Array.isArray(sg.head_ids) && sg.head_ids.length > 0).map(sg => sg.id)
      );
      setSharesInput(Object.fromEntries(members?.map(m => [m.id, '1']) || []));
      setNightsMode('dates');
      setCalcMethod('proportional');
      setDateRangeStart('');
      setDateRangeEnd('');
      setNumNights('');
      setDaysInput({});
      setDate(new Date().toISOString().split('T')[0]);
      setCategory('');
      setNotes('');
      setPayers([]);
      setPendingFiles([]);
      return;
    }

    // Editing: reset state from expense
    setDescription(expense.description || '');
    const expCurrency = expense.currency || baseCurrency;
    setCurrency(expCurrency);
    setExchangeRate(expense.exchange_rate != null ? String(expense.exchange_rate) : '');
    setRateError('');
    if (expense.currency && expense.currency !== baseCurrency && expense.original_amount != null) {
      setAmount(String(expense.original_amount));
    } else {
      setAmount(expense.amount?.toString() || '');
    }
    setPayerId(expense.payer_id || expense.payerId || members?.[0]?.id || '');
    setSplitType(expense.split_type || expense.splitType || 'equal');
    const payerInSplits = expense.splits?.some(s => (s.member_id || s.memberId) === (expense.payer_id || expense.payerId));
    setIncludePayer(payerInSplits !== false);
    setSplitAmong(expense.splits?.map(s => s.member_id || s.memberId) || []);

    const st = expense.split_type || expense.splitType;
    if (st === 'exact') {
      setExactAmounts(Object.fromEntries(expense.splits?.map(s => [s.member_id || s.memberId, s.share.toString()]) || []));
    } else {
      setExactAmounts({});
    }

    if (st === 'percentage') {
      setPercentages(Object.fromEntries(expense.splits?.map(s => [s.member_id || s.memberId, ((s.share / expense.amount) * 100).toFixed(1)]) || []));
    } else {
      setPercentages({});
    }

    if (st === 'shares') {
      if (expense.shares_data) {
        try {
          const parsed = typeof expense.shares_data === 'string' ? JSON.parse(expense.shares_data) : expense.shares_data;
          setSharesInput(Object.fromEntries(Object.entries(parsed).map(([k, v]) => [k, String(v)])));
        } catch {
          setSharesInput(Object.fromEntries(expense.splits?.map(s => [s.member_id || s.memberId, '1']) || []));
        }
      } else if (expense.sharesData) {
        setSharesInput(Object.fromEntries(Object.entries(expense.sharesData).map(([k, v]) => [k, String(v)])));
      } else {
        const shareAmounts = expense.splits?.map(s => s.share) || [];
        if (shareAmounts.length > 0) {
          const amounts = shareAmounts.map(a => Math.round(a * 100));
          const calcGcd = amounts.reduce((g, v) => {
            while (v) { [g, v] = [v, g % v]; }
            return g;
          });
          setSharesInput(Object.fromEntries(expense.splits.map((s, i) => [s.member_id || s.memberId, String(Math.round(amounts[i] / calcGcd))])));
        } else {
          setSharesInput(Object.fromEntries(expense.splits?.map(s => [s.member_id || s.memberId, '1']) || []));
        }
      }
    } else {
      setSharesInput(Object.fromEntries(members?.map(m => [m.id, '1']) || []));
    }

    if (st === 'nights') {
      const nd = expense.nights_data || expense.nightsData;
      if (nd) {
        try {
          const parsed = typeof nd === 'string' ? JSON.parse(nd) : nd;
          setNightsMode(parsed._mode === 'count' ? 'count' : 'dates');
          setCalcMethod(parsed._calc === 'daily' ? 'daily' : 'proportional');
          const { _num_nights, _mode, _calc, ...clean } = parsed;
          setDaysInput(clean);
          if (parsed._mode === 'count') {
            setNumNights(parsed._num_nights || '');
            setDateRangeStart('');
            setDateRangeEnd('');
          } else {
            setDateRangeStart(expense.date_range_start || expense.dateRangeStart || '');
            setDateRangeEnd(expense.date_range_end || expense.dateRangeEnd || '');
            setNumNights('');
          }
        } catch {
          setNightsMode('dates');
          setCalcMethod('proportional');
          setDaysInput({});
          setDateRangeStart(expense.date_range_start || expense.dateRangeStart || '');
          setDateRangeEnd(expense.date_range_end || expense.dateRangeEnd || '');
          setNumNights('');
        }
      } else {
        setNightsMode('dates');
        setCalcMethod('proportional');
        setDaysInput({});
        setDateRangeStart(expense.date_range_start || expense.dateRangeStart || '');
        setDateRangeEnd(expense.date_range_end || expense.dateRangeEnd || '');
        setNumNights('');
      }
    } else {
      setNightsMode('dates');
      setCalcMethod('proportional');
      setDaysInput({});
      setDateRangeStart('');
      setDateRangeEnd('');
      setNumNights('');
    }

    setDate(expense.date || new Date().toISOString().split('T')[0]);
    setCategory(expense.category || '');
    setNotes(expense.notes || '');
    setPayers(parsePayersForExpense(expense, baseCurrency));
    setPendingFiles([]);
  }, [expense?.id, members, baseCurrency]);

  const effectiveSplitAmong = useMemo(() => {
    if (!includePayer && payerId) return splitAmong.filter(id => id !== payerId);
    return splitAmong;
  }, [splitAmong, includePayer, payerId]);

  const toggleMember = (id) => {
    const isAdding = !splitAmong.includes(id);
    setSplitAmong(prev => prev.includes(id) ? prev.filter(m => m !== id) : [...prev, id]);
    if (isAdding) {
      const matchingHeadIds = (subgroups || [])
        .filter(sg => Array.isArray(sg.head_ids) && sg.head_ids.length > 0 && (sg.member_ids || []).includes(id))
        .map(sg => sg.id);
      if (matchingHeadIds.length > 0) {
        setActiveHeadSubgroupIds(prev => [...new Set([...prev, ...matchingHeadIds])]);
      }
    }
  };

  const dayLabels = useMemo(() => {
    if (nightsMode === 'count') {
      const n = parseInt(numNights) || 0;
      if (n <= 0) return [];
      return Array.from({ length: n }, (_, i) => `Night ${i + 1}`);
    }
    if (!dateRangeStart || !dateRangeEnd) return [];
    const start = new Date(dateRangeStart);
    const end = new Date(dateRangeEnd);
    const days = [];
    for (let d = new Date(start); d < end; d.setDate(d.getDate() + 1)) {
      days.push(d.toISOString().split('T')[0]);
    }
    return days;
  }, [nightsMode, numNights, dateRangeStart, dateRangeEnd]);

  const toggleDay = (member_id, day) => {
    setDaysInput(prev => {
      const current = prev[member_id] || [];
      const updated = current.includes(day) ? current.filter(n => n !== day) : [...current, day];
      return { ...prev, [member_id]: updated };
    });
  };

  const fmtDayLabel = (label) => {
    if (label.startsWith('Night ')) return label;
    const dt = new Date(label + 'T12:00:00');
    return dt.toLocaleDateString('en-US', { weekday: 'short', month: 'numeric', day: 'numeric' });
  };

  const isForeignCurrency = currency !== baseCurrency;
  const parsedRate = parseFloat(exchangeRate);
  const hasValidRate = Number.isFinite(parsedRate) && parsedRate > 0;

  const fetchRate = async (fromCur) => {
    if (!adapter?.getExchangeRate || !fromCur || fromCur === baseCurrency) return;
    const reqId = ++rateReqRef.current;
    setFetchingRate(true);
    setRateError('');
    try {
      const data = await adapter.getExchangeRate(fromCur, baseCurrency);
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

  const handleCurrencyChange = (nextCur) => {
    rateReqRef.current += 1;
    setFetchingRate(false);
    setCurrency(nextCur);
    setRateError('');
    if (nextCur === baseCurrency) {
      setExchangeRate('');
    } else if (adapter?.getExchangeRate) {
      fetchRate(nextCur);
    }
  };

  const previewAndBreakdown = useMemo(() => {
    const rawInputAmount = payers.length > 0
      ? payers.reduce((s, p) => s + (parseFloat(p.amount) || 0), 0)
      : (parseFloat(amount) || 0);
    const numAmount = isForeignCurrency
      ? (hasValidRate ? Math.round(rawInputAmount * parsedRate * 100) / 100 : 0)
      : rawInputAmount;
    if (effectiveSplitAmong.length === 0) return { preview: {}, breakdown: null };
    if (numAmount <= 0 && splitType !== 'itemized') return { preview: {}, breakdown: null };

    if (splitType === 'equal') {
      const rounded = Math.round(numAmount * 100) / 100;
      const perPerson = Math.round((rounded / effectiveSplitAmong.length) * 100) / 100;
      const total = Math.round(perPerson * effectiveSplitAmong.length * 100) / 100;
      const remainderCents = Math.round((rounded - total) * 100);
      const result = {};
      effectiveSplitAmong.forEach((id, i) => {
        const adj = i < Math.abs(remainderCents) ? (remainderCents > 0 ? 0.01 : -0.01) : 0;
        result[id] = Math.round((perPerson + adj) * 100) / 100;
      });
      return { preview: result, breakdown: null };
    }
    if (splitType === 'shares') {
      const totalShares = effectiveSplitAmong.reduce((sum, id) => sum + (parseFloat(sharesInput[id]) || 0), 0);
      if (totalShares <= 0) return { preview: {}, breakdown: null };
      const result = {};
      effectiveSplitAmong.forEach(id => {
        result[id] = Math.round((parseFloat(sharesInput[id]) / totalShares) * numAmount * 100) / 100;
      });
      return { preview: result, breakdown: null };
    }
    if (splitType === 'nights' && dayLabels.length > 0) {
      const occupiedDays = dayLabels.filter(day =>
        effectiveSplitAmong.some(id => (daysInput[id] || []).includes(day))
      ).length;
      if (occupiedDays === 0) return { preview: {}, breakdown: null };

      if (calcMethod === 'daily') {
        const perDayCost = numAmount / occupiedDays;
        const result = {};
        const dayDetail = [];
        dayLabels.forEach(day => {
          const present = effectiveSplitAmong.filter(id => (daysInput[id] || []).includes(day));
          if (present.length === 0) return;
          const sharePerPerson = perDayCost / present.length;
          const names = present.map(id => members?.find(m => m.id === id)?.name || id);
          dayDetail.push({ day, names, count: present.length, perDayCost, sharePerPerson });
          present.forEach(id => { result[id] = (result[id] || 0) + sharePerPerson; });
        });
        Object.keys(result).forEach(id => { result[id] = Math.round(result[id] * 100) / 100; });
        let allocated = Object.values(result).reduce((s, v) => s + v, 0);
        let rem = Math.round((numAmount - allocated) * 100);
        let roundingNote = null;
        if (rem !== 0) {
          const sorted = Object.entries(result).sort((a, b) => b[1] - a[1]);
          const dir = rem > 0 ? 1 : -1;
          roundingNote = { amount: rem * 0.01, direction: dir > 0 ? 'added to' : 'subtracted from', recipient: members?.find(m => m.id === sorted[0][0])?.name || 'unknown' };
          for (let i = 0; i < Math.abs(rem) && i < sorted.length; i++) result[sorted[i][0]] = Math.round((result[sorted[i][0]] + dir * 0.01) * 100) / 100;
        }
        return { preview: result, breakdown: { method: 'daily', occupiedDayCount: occupiedDays, totalDays: dayLabels.length, perDayCost, dayDetail, roundingNote } };
      }

      // proportional
      const totalOccupiedPersonDays = dayLabels.reduce((sum, day) => {
        return sum + effectiveSplitAmong.filter(id => (daysInput[id] || []).includes(day)).length;
      }, 0);
      if (totalOccupiedPersonDays === 0) return { preview: {}, breakdown: null };
      const perOccupiedDay = numAmount / totalOccupiedPersonDays;
      const result = {};
      const personDetail = [];
      effectiveSplitAmong.forEach(id => {
        const personDays = (daysInput[id] || []).filter(d => dayLabels.includes(d)).length;
        const raw = personDays * perOccupiedDay;
        const rounded = Math.round(raw * 100) / 100;
        result[id] = rounded;
        personDetail.push({ id, name: members?.find(m => m.id === id)?.name || id, days: personDays, rate: perOccupiedDay, rounded });
      });
      let allocated = Object.values(result).reduce((s, v) => s + v, 0);
      let rem = Math.round((numAmount - allocated) * 100);
      let roundingNote = null;
      if (rem !== 0) {
        const sorted = effectiveSplitAmong.map(id => [id, (daysInput[id] || []).length]).sort((a, b) => b[1] - a[1]);
        const dir = rem > 0 ? 1 : -1;
        roundingNote = { amount: rem * 0.01, direction: dir > 0 ? 'added to' : 'subtracted from', recipient: members?.find(m => m.id === sorted[0][0])?.name || 'unknown' };
        for (let i = 0; i < Math.abs(rem) && i < sorted.length; i++) result[sorted[i][0]] = Math.round((result[sorted[i][0]] + dir * 0.01) * 100) / 100;
      }
      return { preview: result, breakdown: { method: 'proportional', totalPersonDays: totalOccupiedPersonDays, perOccupiedDay, personDetail, roundingNote } };
    }
    if (splitType === 'exact') {
      const result = {};
      effectiveSplitAmong.forEach(id => { result[id] = parseFloat(exactAmounts[id]) || 0; });
      return { preview: result, breakdown: null };
    }
    if (splitType === 'percentage') {
      const result = {};
      effectiveSplitAmong.forEach(id => {
        result[id] = Math.round(numAmount * (parseFloat(percentages[id]) || 0) / 100 * 100) / 100;
      });
      return { preview: result, breakdown: null };
    }
    if (splitType === 'itemized') {
      const preTaxByMember = {};
      effectiveSplitAmong.forEach(id => {
        const val = parseAmountExpression(itemizedItems[id]);
        if (Number.isFinite(val) && val > 0) preTaxByMember[id] = val;
      });
      sharedItems.forEach(si => {
        const amt = parseAmountExpression(si.amount);
        if (!Number.isFinite(amt) || amt <= 0) return;
        const participants = (si.member_ids && si.member_ids.length > 0 ? si.member_ids : effectiveSplitAmong)
          .filter(id => effectiveSplitAmong.includes(id));
        if (participants.length === 0) return;
        const perPerson = amt / participants.length;
        participants.forEach(id => { preTaxByMember[id] = (preTaxByMember[id] || 0) + perPerson; });
      });
      const included = Object.entries(preTaxByMember).filter(([, v]) => v > 0);
      const subtotal = included.reduce((s, [, v]) => s + v, 0);
      if (subtotal <= 0) return { preview: {}, breakdown: null };
      const taxAmt = taxMode === 'amt' ? (parseFloat(taxAmount) || 0) : subtotal * ((parseFloat(taxRate) || 0) / 100);
      const tipAmt = tipMode === 'amt' ? (parseFloat(tipAmount) || 0) : subtotal * ((parseFloat(tipRate) || 0) / 100);
      const computedTotal = Math.round((subtotal + taxAmt + tipAmt) * 100) / 100;
      const convertedComputed = isForeignCurrency
        ? (hasValidRate ? Math.round(computedTotal * parsedRate * 100) / 100 : 0)
        : computedTotal;
      const targetTotal = numAmount > 0 ? Math.round(numAmount * 100) / 100 : convertedComputed;
      if (targetTotal <= 0) return { preview: {}, breakdown: null };

      const result = {};
      let allocated = 0;
      included.forEach(([id, val]) => {
        const s = Math.round((val / subtotal) * targetTotal * 100) / 100;
        result[id] = s;
        allocated += s;
      });
      const remCents = Math.round((targetTotal - allocated) * 100);
      if (remCents !== 0) {
        const sorted = [...included].sort((a, b) => b[1] - a[1]);
        const dir = remCents > 0 ? 0.01 : -0.01;
        for (let i = 0; i < Math.abs(remCents) && i < sorted.length; i++) {
          result[sorted[i][0]] = Math.round((result[sorted[i][0]] + dir) * 100) / 100;
        }
      }
      return { preview: result, breakdown: null };
    }

    return { preview: {}, breakdown: null };
  }, [amount, splitType, effectiveSplitAmong, sharesInput, exactAmounts, percentages, itemizedItems, sharedItems, taxMode, taxRate, taxAmount, tipMode, tipRate, tipAmount, daysInput, dayLabels, calcMethod, members, payers, isForeignCurrency, hasValidRate, parsedRate]);

  const itemizedSummary = useMemo(() => {
    let subtotal = 0;
    let hasInvalidExpr = false;
    effectiveSplitAmong.forEach(id => {
      const raw = itemizedItems[id];
      if (raw !== undefined && raw !== '') {
        const val = parseAmountExpression(raw);
        if (Number.isNaN(val)) hasInvalidExpr = true;
        else if (val > 0) subtotal += val;
      }
    });
    sharedItems.forEach(si => {
      if (si.amount !== undefined && si.amount !== '') {
        const amt = parseAmountExpression(si.amount);
        if (Number.isNaN(amt)) hasInvalidExpr = true;
        else if (amt > 0) {
          const participants = (si.member_ids && si.member_ids.length > 0 ? si.member_ids : effectiveSplitAmong)
            .filter(id => effectiveSplitAmong.includes(id));
          if (participants.length > 0) subtotal += amt;
        }
      }
    });
    const tRate = parseFloat(taxRate) || 0;
    const pRate = parseFloat(tipRate) || 0;
    const taxAmt = taxMode === 'amt' ? (parseFloat(taxAmount) || 0) : subtotal * (tRate / 100);
    const tipAmt = tipMode === 'amt' ? (parseFloat(tipAmount) || 0) : subtotal * (pRate / 100);
    const computedTotal = Math.round((subtotal + taxAmt + tipAmt) * 100) / 100;
    return { subtotal, taxRate: tRate, tipRate: pRate, taxAmt, tipAmt, computedTotal, hasInvalidExpr };
  }, [effectiveSplitAmong, itemizedItems, sharedItems, taxMode, taxRate, taxAmount, tipMode, tipRate, tipAmount]);

  const relevantHeadSubgroups = useMemo(() => {
    const splitSet = new Set(effectiveSplitAmong);
    return (subgroups || []).filter(sg =>
      Array.isArray(sg.head_ids) && sg.head_ids.length > 0 &&
      (sg.member_ids || []).some(mid => splitSet.has(mid))
    );
  }, [subgroups, effectiveSplitAmong]);

  const activeHeadSubgroups = useMemo(() => {
    const activeSet = new Set(activeHeadSubgroupIds);
    return relevantHeadSubgroups.filter(sg => activeSet.has(sg.id));
  }, [relevantHeadSubgroups, activeHeadSubgroupIds]);

  const finalPreview = useMemo(() => {
    if (Object.keys(previewAndBreakdown.preview).length === 0) return {};
    return activeHeadSubgroups.length > 0
      ? applySubgroupHeads(previewAndBreakdown.preview, activeHeadSubgroups)
      : previewAndBreakdown.preview;
  }, [previewAndBreakdown.preview, activeHeadSubgroups]);

  const applySubgroupPreset = (sg) => {
    const sgMembers = (sg.member_ids || []).filter(id => members?.some(m => m.id === id));
    if (sgMembers.length === 0) return;
    const hasHead = Array.isArray(sg.head_ids) && sg.head_ids.length > 0;
    const allSelected = splitAmong.length === (members?.length || 0);
    const allSgSelected = sgMembers.every(id => splitAmong.includes(id));

    if (allSelected && sgMembers.length < (members?.length || 0)) {
      setSplitAmong(sgMembers);
      if (hasHead) setActiveHeadSubgroupIds([sg.id]);
    } else if (allSgSelected) {
      setSplitAmong(splitAmong.filter(id => !sgMembers.includes(id)));
      if (hasHead) setActiveHeadSubgroupIds(prev => prev.filter(id => id !== sg.id));
    } else {
      setSplitAmong([...new Set([...splitAmong, ...sgMembers])]);
      if (hasHead) setActiveHeadSubgroupIds(prev => (prev.includes(sg.id) ? prev : [...prev, sg.id]));
    }
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    let rawAmount = parseFloat(amount);
    if (payers.length > 0) {
      rawAmount = payers.reduce((s, p) => s + (parseFloat(p.amount) || 0), 0);
    } else if (splitType === 'itemized' && (!rawAmount || rawAmount <= 0) && itemizedSummary.computedTotal > 0) {
      rawAmount = itemizedSummary.computedTotal;
    }
    if (!rawAmount || rawAmount <= 0) { setError(`Amount must be greater than ${getCurrencySymbol(currency)}0`); return; }
    if (isForeignCurrency && (!Number.isFinite(parsedRate) || parsedRate <= 0)) {
      setError(t('currency.rateRequired'));
      return;
    }
    const numAmount = isForeignCurrency
      ? Math.round(rawAmount * parsedRate * 100) / 100
      : Math.round(rawAmount * 100) / 100;
    if (!numAmount || numAmount <= 0) { setError(`Amount must be greater than ${getCurrencySymbol(baseCurrency)}0`); return; }
    if (!description.trim()) { setError('Description is required'); return; }
    if (!payerId) { setError('Select who paid'); return; }
    if (effectiveSplitAmong.length === 0) { setError('At least one person must be in the split'); return; }
    if (splitType === 'exact') {
      const total = effectiveSplitAmong.reduce((sum, id) => sum + (parseFloat(exactAmounts[id]) || 0), 0);
      if (Math.abs(total - numAmount) > 0.01) { setError(`Amounts must equal total (${formatMoney(numAmount, baseCurrency)}). Current: ${formatMoney(total, baseCurrency)}`); return; }
    }
    if (splitType === 'percentage') {
      const total = effectiveSplitAmong.reduce((sum, id) => sum + (parseFloat(percentages[id]) || 0), 0);
      if (Math.abs(total - 100) > 0.01) { setError(`Percentages must total 100%. Current: ${total.toFixed(1)}%`); return; }
    }
    if (splitType === 'shares') {
      if (effectiveSplitAmong.reduce((sum, id) => sum + (parseFloat(sharesInput[id]) || 0), 0) <= 0) { setError('Total shares must be > 0'); return; }
    }
    if (splitType === 'itemized') {
      if (itemizedSummary.hasInvalidExpr) { setError('Use numbers or simple + expressions (e.g. 14.50 + 6)'); return; }
      if (itemizedSummary.subtotal <= 0) { setError(`Enter at least one pre-tax price greater than ${getCurrencySymbol(currency)}0`); return; }
      if (taxMode === 'pct' && (itemizedSummary.taxRate < 0 || itemizedSummary.taxRate > 100)) { setError('Tax rate must be between 0% and 100%'); return; }
      if (tipMode === 'pct' && (itemizedSummary.tipRate < 0 || itemizedSummary.tipRate > 200)) { setError('Tip percentage must be between 0% and 200%'); return; }
    }
    if (splitType === 'nights') {
      if (nightsMode === 'dates' && (!dateRangeStart || !dateRangeEnd)) { setError('Select a date range'); return; }
      if (nightsMode === 'count' && (!numNights || parseInt(numNights) <= 0)) { setError('Enter number of nights'); return; }
      if (!effectiveSplitAmong.some(id => (daysInput[id] || []).length > 0)) { setError('Select which days each person was present'); return; }
    }
    let submitPayers = payers;
    if (payers.length > 0) {
      const payerTotal = payers.reduce((s, p) => s + (parseFloat(p.amount) || 0), 0);
      if (Math.abs(payerTotal - rawAmount) > 0.01) {
        setError(`Payer amounts must sum to ${formatMoney(rawAmount, currency)}. Current total: ${formatMoney(payerTotal, currency)}`);
        return;
      }
      if (payers.some(p => !p.amount || parseFloat(p.amount) <= 0)) {
        setError(`Each payer must have an amount > ${getCurrencySymbol(currency)}0`);
        return;
      }
      submitPayers = isForeignCurrency
        ? scalePayerAmounts(payers, parsedRate, numAmount)
        : payers.map(p => ({ member_id: p.member_id, amount: Math.round((parseFloat(p.amount) || 0) * 100) / 100 }));
    }

    const payload = {
      description: description.trim(),
      amount: numAmount,
      payer_id: payerId,
      split_type: splitType,
      split_among: effectiveSplitAmong,
      date,
      ...(isForeignCurrency
        ? { currency, original_amount: Math.round(rawAmount * 100) / 100, exchange_rate: parsedRate }
        : { currency: baseCurrency, original_amount: null, exchange_rate: null }),
    };
    if (splitType === 'exact') {
      payload.exact_amounts = Object.fromEntries(effectiveSplitAmong.map(id => [id, parseFloat(exactAmounts[id]) || 0]));
    }
    if (splitType === 'percentage') {
      payload.percentages = Object.fromEntries(effectiveSplitAmong.map(id => [id, parseFloat(percentages[id]) || 0]));
    }
    if (splitType === 'shares') payload.shares = Object.fromEntries(effectiveSplitAmong.map(id => [id, parseFloat(sharesInput[id]) || 1]));
    if (splitType === 'itemized') {
      const cleanItems = {};
      effectiveSplitAmong.forEach(id => {
        const v = parseAmountExpression(itemizedItems[id]);
        if (Number.isFinite(v) && v > 0) cleanItems[id] = v;
      });
      const cleanShared = sharedItems
        .map(si => ({
          label: (si.label || '').trim(),
          amount: parseAmountExpression(si.amount),
          member_ids: (si.member_ids && si.member_ids.length > 0 ? si.member_ids : effectiveSplitAmong)
            .filter(id => effectiveSplitAmong.includes(id)),
        }))
        .filter(si => Number.isFinite(si.amount) && si.amount > 0 && si.member_ids.length > 0);

      payload.itemized = {
        items: cleanItems,
        shared_items: cleanShared,
        tax_mode: taxMode,
        tax_rate: taxMode === 'pct' ? (parseFloat(taxRate) || 0) : 0,
        tax_amount: taxMode === 'amt' ? (parseFloat(taxAmount) || 0) : 0,
        tip_mode: tipMode,
        tip_rate: tipMode === 'pct' ? (parseFloat(tipRate) || 0) : 0,
        tip_amount: tipMode === 'amt' ? (parseFloat(tipAmount) || 0) : 0,
      };
    }
    if (activeHeadSubgroups.length > 0) {
      payload.head_subgroup_ids = activeHeadSubgroups.map(sg => sg.id);
    } else if (isEditing) {
      payload.head_subgroup_ids = [];
    }
    if (splitType === 'nights') {
      payload.nights = daysInput;
      payload.nights_mode = nightsMode;
      payload.calc_method = calcMethod;
      if (nightsMode === 'dates') { payload.date_range_start = dateRangeStart; payload.date_range_end = dateRangeEnd; }
      if (nightsMode === 'count') { payload.num_nights = parseInt(numNights) || 0; }
    }
    if (isEditing) {
      payload.category = category || '';
      payload.notes = notes.trim();
      payload.payers = submitPayers;
    } else {
      if (category !== undefined && category !== '') payload.category = category;
      if (notes.trim() !== '') payload.notes = notes.trim();
      if (submitPayers.length > 0) payload.payers = submitPayers;
    }

    setLoading(true);
    try {
      if (isEditing) {
        await adapter.editExpense(expense.id, payload);
        onSaved();
      } else {
        const newExpense = await adapter.addExpense(payload);
        // Deferred upload of pending files (server app only)
        if (features.attachments && pendingFiles.length > 0 && newExpense?.id && adapter.uploadAttachment) {
          setUploadingReceipts(true);
          for (const file of pendingFiles) {
            try { await adapter.uploadAttachment(newExpense.id, file); }
            catch (uerr) { console.error('Attachment upload failed:', uerr); }
          }
          setUploadingReceipts(false);
        }
        onSaved();
      }
    } catch (err) { setError(err.message); }
    finally { setLoading(false); }
  };

  const toggleAll = () => {
    if (splitAmong.length === members.length) {
      setSplitAmong([]);
    } else {
      setSplitAmong(members.map(m => m.id));
      setActiveHeadSubgroupIds(
        (subgroups || []).filter(sg => Array.isArray(sg.head_ids) && sg.head_ids.length > 0).map(sg => sg.id)
      );
    }
  };

  const splitTypes = [
    { key: 'equal', label: t('exp.equal') },
    { key: 'itemized', label: t('exp.itemized') },
    { key: 'shares', label: t('exp.shares') },
    { key: 'nights', label: t('exp.nights') },
    { key: 'exact', label: t('exp.exact') },
    { key: 'percentage', label: t('exp.percentage') },
  ];

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={e => e.stopPropagation()}>
        <div className="modal-header">
          <h2 className="modal-title">{isEditing ? t('exp.editTitle') : isDuplicate ? t('exp.duplicateTitle') : t('exp.addTitle')}</h2>
          <button className="modal-close" onClick={onClose}>✕</button>
        </div>

        {error && <div className="error" style={{ margin: '0 0 14px' }}>{error}</div>}

        <form onSubmit={handleSubmit}>
          <div className="form-group">
            <label className="form-label">{t('exp.description')}</label>
            <input className="form-input" placeholder={t('exp.descPlaceholder')} value={description}
              onChange={e => setDescription(e.target.value)} maxLength={100} autoFocus />
          </div>

          <div className="form-group">
            <label className="form-label">{t('exp.amount')}{payers.length > 0 ? t('exp.sumOfPayers') : ''}</label>
            {allowCurrencySwitch ? (
              <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <select
                  className="form-input"
                  aria-label={t('currency.label')}
                  style={{ width: 'auto', minWidth: 94, flexShrink: 0 }}
                  value={currency}
                  onChange={e => handleCurrencyChange(e.target.value)}
                >
                  {!CURRENCIES.some(c => c.code === currency) && (
                    <option value={currency}>{currency}</option>
                  )}
                  {CURRENCIES.map(c => (
                    <option key={c.code} value={c.code}>{c.code} {c.symbol.trim()}</option>
                  ))}
                </select>
                <div style={{ flex: 1 }}>
                  {payers.length > 0 ? (
                    <div className="form-input" style={{ opacity: 0.7, cursor: 'default' }}>
                      {formatMoney(payers.reduce((s, p) => s + (parseFloat(p.amount) || 0), 0), currency)}
                    </div>
                  ) : (
                    <NumberInput step="0.01" min="0.01" placeholder="0.00"
                      value={amount} onChange={e => setAmount(e.target.value)} />
                  )}
                </div>
              </div>
            ) : (
              payers.length > 0 ? (
                <div className="form-input" style={{ opacity: 0.7, cursor: 'default' }}>
                  {formatMoney(payers.reduce((s, p) => s + (parseFloat(p.amount) || 0), 0), baseCurrency)}
                </div>
              ) : (
                <NumberInput step="0.01" min="0.01" placeholder="0.00"
                  value={amount} onChange={e => setAmount(e.target.value)} />
              )
            )}
            {allowCurrencySwitch && isForeignCurrency && (
              <div style={{ marginTop: 8, padding: '8px 10px', borderRadius: 8, background: 'var(--bg-elevated, rgba(255,255,255,0.04))', border: '1px solid var(--border)' }}>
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
                      onClick={() => fetchRate(currency)}
                      style={{ width: 'auto', whiteSpace: 'nowrap' }}
                    >
                      {fetchingRate ? t('currency.fetching') : `↻ ${t('currency.fetchRate')}`}
                    </button>
                  )}
                </div>
                {rateError && (
                  <div style={{ fontSize: '0.75rem', color: 'var(--danger, #e5534b)', marginTop: 4 }}>{rateError}</div>
                )}
                {hasValidRate && (() => {
                  const rawPreviewAmt = payers.length > 0
                    ? payers.reduce((s, p) => s + (parseFloat(p.amount) || 0), 0)
                    : (parseFloat(amount) > 0 ? parseFloat(amount) : (splitType === 'itemized' ? itemizedSummary.computedTotal : 0));
                  return (
                    <div style={{ fontSize: '0.76rem', color: 'var(--text-dim)', marginTop: 5, display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
                      <span>{t('currency.rateHint', { from: currency, rate: parsedRate, to: baseCurrency })}</span>
                      {rawPreviewAmt > 0 && (
                        <strong style={{ color: 'var(--text)' }}>
                          {t('currency.convertedPreview', {
                            base: baseCurrency,
                            amount: formatMoney(Math.round(rawPreviewAmt * parsedRate * 100) / 100, baseCurrency),
                          })}
                        </strong>
                      )}
                    </div>
                  );
                })()}
              </div>
            )}
          </div>

          <div className="form-group category-row">
            <span className="category-row-label">{t('exp.category')}</span>
            <div className="category-strip" role="group" aria-label={t('exp.category')}>
              {Object.entries(CATEGORY_MAP).map(([key, cat]) => {
                const active = category === key;
                return (
                  <button
                    key={key}
                    type="button"
                    className={`category-chip ${active ? 'selected' : category ? 'dimmed' : ''}`}
                    style={active ? {
                      background: `color-mix(in srgb, ${cat.color} 16%, transparent)`,
                      borderColor: cat.color,
                      color: cat.color,
                    } : undefined}
                    aria-pressed={active}
                    onClick={() => setCategory(active ? '' : key)}
                  >
                    {t(`cat.${key}`)}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="form-group">
            <label className="form-label">{t('exp.paidBy')}</label>
            {payers.length === 0 ? (
              <select className="form-input" value={payerId} onChange={e => setPayerId(e.target.value)}>
                <option value="">Select...</option>
                {members?.map(m => (
                  <option key={m.id} value={m.id}>{m.name}</option>
                ))}
              </select>
            ) : (
              <div style={{ fontSize: '0.82rem', color: 'var(--text-muted)' }}>Single payer hidden — split payment active</div>
            )}
          </div>

          {features.multiPayer && (
            <div className="form-group" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <input type="checkbox" id="splitPayer" checked={payers.length > 0} onChange={e => {
                if (e.target.checked) {
                  setPayers([{ member_id: payerId || members?.[0]?.id, amount: amount || '' }]);
                } else {
                  setPayers([]);
                }
              }} />
              <label htmlFor="splitPayer" className="form-label" style={{ margin: 0, cursor: 'pointer' }}>{t('exp.splitPayment')}</label>
            </div>
          )}

          {features.multiPayer && payers.length > 0 && (
            <div className="form-group">
              <label className="form-label">Payers</label>
              {payers.map((p, idx) => {
                const m = members?.find(m => m.id === p.member_id);
                return (
                  <div key={idx} style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 8 }}>
                    <span className="member-dot" style={{ background: m?.color }} />
                    <select className="form-input" value={p.member_id} style={{ flex: 1 }}
                      onChange={e => setPayers(prev => prev.map((pp, i) => i === idx ? { ...pp, member_id: e.target.value } : pp))}>
                      {members?.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
                    </select>
                    <NumberInput step="0.01" min="0.01" style={{ width: 100 }}
                      value={p.amount?.toString() || ''}
                      onChange={e => setPayers(prev => prev.map((pp, i) => i === idx ? { ...pp, amount: e.target.value } : pp))} />
                    <button type="button" className="btn btn-ghost btn-xs" onClick={() => setPayers(prev => prev.filter((_, i) => i !== idx))} title="Remove">✕</button>
                  </div>
                );
              })}
              <button type="button" className="btn btn-ghost btn-xs" onClick={() => setPayers(prev => [...prev, { member_id: members?.[0]?.id, amount: '' }])}>
                + Add payer
              </button>
              {payers.length > 0 && (
                <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)', marginTop: 6 }}>
                  Paid total: {formatMoney(payers.reduce((s, p) => s + (parseFloat(p.amount) || 0), 0), currency)}
                </div>
              )}
            </div>
          )}

          <div className="form-group" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <input type="checkbox" id="includePayer" checked={includePayer} onChange={e => setIncludePayer(e.target.checked)} />
            <label htmlFor="includePayer" className="form-label" style={{ margin: 0, cursor: 'pointer' }}>{t('exp.includePayer')}</label>
          </div>

          <div className="form-group">
            <label className="form-label">{t('exp.splitType')}</label>
            <div className="split-type-toggle">
              {splitTypes.map(st => (
                <button key={st.key} type="button" className={`split-type-btn ${splitType === st.key ? 'active' : ''}`}
                  onClick={() => setSplitType(st.key)}>{st.label}</button>
              ))}
            </div>
          </div>

          <div className="form-group">
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 8 }}>
              <label className="form-label" style={{ marginBottom: 0 }}>{t('exp.splitAmong')}</label>
              <button type="button" className="split-action-btn" onClick={toggleAll}>
                {splitAmong.length === members.length ? t('exp.deselectAll') : t('exp.selectAll')}
              </button>
            </div>
            {subgroups.length > 0 && (
              <div style={{ display: 'flex', gap: '6px 8px', flexWrap: 'wrap', marginBottom: 10 }}>
                {subgroups.map(sg => {
                  const hasHead = Array.isArray(sg.head_ids) && sg.head_ids.length > 0;
                  const sgMembers = (sg.member_ids || []).filter(id => members?.some(m => m.id === id));
                  const headNames = hasHead
                    ? sg.head_ids.map(hid => members?.find(m => m.id === hid)?.name).filter(Boolean).join(', ')
                    : '';
                  const allSelected = splitAmong.length === (members?.length || 0);
                  const allSgSelected = sgMembers.length > 0 && sgMembers.every(id => splitAmong.includes(id));
                  const isActive = allSgSelected && !(allSelected && sgMembers.length < (members?.length || 0));
                  return (
                    <button
                      key={sg.id}
                      type="button"
                      className={`btn btn-xs ${isActive ? 'btn-primary' : 'btn-secondary'}`}
                      style={{ width: 'auto', borderRadius: 'var(--radius-full)', fontSize: '0.72rem', padding: '4px 10px' }}
                      aria-pressed={isActive}
                      onClick={() => applySubgroupPreset(sg)}
                      title={hasHead ? `${sg.label} — billed to ${headNames}` : `Toggle ${sg.label} (${sgMembers.length} members)`}
                    >
                      {hasHead ? `${sg.label} · → ${headNames}` : `${sg.label} (${sgMembers.length})`}
                    </button>
                  );
                })}
              </div>
            )}
            <div className="member-chips">
              {members?.map(m => {
                const excluded = !includePayer && m.id === payerId;
                return (
                  <span key={m.id} className={`member-chip ${splitAmong.includes(m.id) ? 'selected' : ''}`}
                    style={{
                      background: splitAmong.includes(m.id) && !excluded ? m.color + '20' : 'var(--surface2)',
                      borderColor: splitAmong.includes(m.id) && !excluded ? m.color : 'var(--border)',
                      opacity: excluded ? 0.35 : 1,
                      cursor: excluded ? 'not-allowed' : 'pointer',
                    }}
                    onClick={() => !excluded && toggleMember(m.id)}>
                    <span className="member-dot" style={{ background: m.color }} />
                    {m.name}{!includePayer && m.id === payerId && <span style={{ fontSize: '0.65rem', opacity: 0.5, marginLeft: 2 }}>(payer)</span>}
                  </span>
                );
              })}
            </div>
            {relevantHeadSubgroups.length > 0 && (
              <div style={{ marginTop: 8, padding: '8px 10px', background: 'var(--surface2)', borderRadius: 'var(--radius-sm)', fontSize: '0.76rem' }}>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                  {relevantHeadSubgroups.map(sg => {
                    const checked = activeHeadSubgroupIds.includes(sg.id);
                    const headNames = (sg.head_ids || []).map(hid => members?.find(m => m.id === hid)?.name || '?').join(', ');
                    const includedCount = (sg.member_ids || []).filter(mid => effectiveSplitAmong.includes(mid)).length;
                    return (
                      <label key={sg.id} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={e => {
                            if (e.target.checked) {
                              setActiveHeadSubgroupIds(prev => (prev.includes(sg.id) ? prev : [...prev, sg.id]));
                            } else {
                              setActiveHeadSubgroupIds(prev => prev.filter(id => id !== sg.id));
                            }
                          }}
                        />
                        <span>
                          Charge <strong>{sg.label}</strong> ({includedCount} {includedCount === 1 ? 'person' : 'people'}) to <strong>{headNames}</strong>
                        </span>
                      </label>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          {splitType === 'itemized' && (
            <div className="form-group" style={{ background: 'var(--surface2)', borderRadius: 'var(--radius-sm)', padding: 12 }}>
              <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginBottom: 10 }}>
                <div style={{ flex: 1, minWidth: 130 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                    <label className="form-label" style={{ fontSize: '0.74rem', marginBottom: 0 }}>
                      Tax ({taxMode === 'pct' ? '%' : getCurrencySymbol(currency).trim()})
                    </label>
                    <button
                      type="button"
                      className="btn btn-ghost btn-xs"
                      style={{ width: 'auto', padding: '1px 6px', fontSize: '0.68rem' }}
                      onClick={() => setTaxMode(m => (m === 'pct' ? 'amt' : 'pct'))}
                    >
                      Use {taxMode === 'pct' ? getCurrencySymbol(currency).trim() : '%'}
                    </button>
                  </div>
                  {taxMode === 'pct' ? (
                    <NumberInput step="0.01" min="0" max="100" placeholder="e.g. 8.875"
                      value={taxRate} onChange={e => setTaxRate(e.target.value)} />
                  ) : (
                    <NumberInput step="0.01" min="0" placeholder="e.g. 4.84"
                      value={taxAmount} onChange={e => setTaxAmount(e.target.value)} />
                  )}
                </div>
                <div style={{ flex: 1, minWidth: 130 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                    <label className="form-label" style={{ fontSize: '0.74rem', marginBottom: 0 }}>
                      Tip ({tipMode === 'pct' ? '%' : getCurrencySymbol(currency).trim()})
                    </label>
                    <button
                      type="button"
                      className="btn btn-ghost btn-xs"
                      style={{ width: 'auto', padding: '1px 6px', fontSize: '0.68rem' }}
                      onClick={() => setTipMode(m => (m === 'pct' ? 'amt' : 'pct'))}
                    >
                      Use {tipMode === 'pct' ? getCurrencySymbol(currency).trim() : '%'}
                    </button>
                  </div>
                  {tipMode === 'pct' ? (
                    <NumberInput step="0.1" min="0" max="200" placeholder="e.g. 18"
                      value={tipRate} onChange={e => setTipRate(e.target.value)} />
                  ) : (
                    <NumberInput step="0.01" min="0" placeholder="e.g. 12.00"
                      value={tipAmount} onChange={e => setTipAmount(e.target.value)} />
                  )}
                </div>
              </div>
              {tipMode === 'pct' && (
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 12 }}>
                  <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)', alignSelf: 'center' }}>Quick tip:</span>
                  {['0', '15', '18', '20'].map(pct => (
                    <button
                      key={pct}
                      type="button"
                      className={`btn btn-xs ${tipRate === pct ? 'btn-primary' : 'btn-ghost'}`}
                      style={{ width: 'auto', padding: '2px 8px', fontSize: '0.72rem' }}
                      onClick={() => setTipRate(pct)}
                    >
                      {pct}%
                    </button>
                  ))}
                </div>
              )}
              <label className="form-label" style={{ fontSize: '0.74rem', marginBottom: 6 }}>
                Pre-tax price per person <span style={{ color: 'var(--text-muted)', fontWeight: 400 }}>(supports + e.g. 14.5 + 6)</span>
              </label>
              {effectiveSplitAmong.map(id => {
                const m = members?.find(m => m.id === id);
                const rawVal = itemizedItems[id] || '';
                const parsed = parseAmountExpression(rawVal);
                const showSum = rawVal.includes('+') && Number.isFinite(parsed) && parsed > 0;
                return (
                  <div key={id} className="share-section" style={{ marginBottom: 6 }}>
                    <span className="member-dot" style={{ background: m?.color }} />
                    <span style={{ flex: 1, fontWeight: 500 }}>
                      {m?.name}
                      {showSum && <span style={{ fontSize: '0.7rem', color: 'var(--text-muted)', marginLeft: 5 }}>= {formatMoney(parsed, currency)}</span>}
                    </span>
                    <input
                      type="text"
                      inputMode="decimal"
                      className="form-input"
                      placeholder="0.00"
                      style={{ width: 135, padding: '6px 10px', fontSize: '0.84rem' }}
                      value={rawVal}
                      onChange={e => setItemizedItems(prev => ({ ...prev, [id]: e.target.value }))}
                    />
                  </div>
                );
              })}

              {/* Shared pre-tax items (e.g. appetizers, pitchers) */}
              <div style={{ marginTop: 10, paddingTop: 8, borderTop: '1px solid var(--border)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: sharedItems.length > 0 ? 8 : 0 }}>
                  <span style={{ fontSize: '0.74rem', fontWeight: 600, color: 'var(--text-dim)' }}>Shared items (pre-tax)</span>
                  <button
                    type="button"
                    className="btn btn-ghost btn-xs"
                    style={{ width: 'auto' }}
                    onClick={() => setSharedItems(prev => [...prev, { label: '', amount: '', member_ids: [...effectiveSplitAmong] }])}
                  >
                    + Add shared item
                  </button>
                </div>
                {sharedItems.map((si, idx) => (
                  <div key={idx} style={{
                    padding: 8, marginBottom: 6, background: 'var(--surface, rgba(255,255,255,0.03))',
                    borderRadius: 'var(--radius-sm)', border: '1px solid var(--border)',
                  }}>
                    <div style={{ display: 'flex', gap: 6, alignItems: 'center', marginBottom: 6 }}>
                      <input
                        className="form-input"
                        style={{ flex: 1, padding: '5px 8px', fontSize: '0.8rem' }}
                        placeholder="e.g. Nachos, Wine"
                        value={si.label}
                        onChange={e => setSharedItems(prev => prev.map((row, i) => i === idx ? { ...row, label: e.target.value } : row))}
                      />
                      <input
                        type="text"
                        inputMode="decimal"
                        className="form-input"
                        style={{ width: 92, padding: '5px 8px', fontSize: '0.8rem' }}
                        placeholder="0.00"
                        value={si.amount}
                        onChange={e => setSharedItems(prev => prev.map((row, i) => i === idx ? { ...row, amount: e.target.value } : row))}
                      />
                      <button
                        type="button"
                        className="btn btn-xs"
                        style={{ width: 'auto', background: 'var(--red-dim)', color: 'var(--red)', padding: '3px 7px' }}
                        onClick={() => setSharedItems(prev => prev.filter((_, i) => i !== idx))}
                      >
                        Remove
                      </button>
                    </div>
                    <div className="member-chips" style={{ gap: 6 }}>
                      {effectiveSplitAmong.map(mid => {
                        const m = members?.find(mm => mm.id === mid);
                        const selected = (si.member_ids || []).includes(mid);
                        return (
                          <span
                            key={mid}
                            className={`member-chip ${selected ? 'selected' : ''}`}
                            style={{
                              fontSize: '0.7rem', padding: '2px 7px', cursor: 'pointer',
                              background: selected ? (m?.color || '#666') + '20' : 'var(--surface2)',
                              borderColor: selected ? (m?.color || '#666') : 'transparent',
                            }}
                            onClick={() => setSharedItems(prev => prev.map((row, i) => {
                              if (i !== idx) return row;
                              const nextIds = (row.member_ids || []).includes(mid)
                                ? row.member_ids.filter(x => x !== mid)
                                : [...(row.member_ids || []), mid];
                              return { ...row, member_ids: nextIds };
                            }))}
                          >
                            {m?.name}
                          </span>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>

              {itemizedSummary.subtotal > 0 && (
                <div style={{ marginTop: 10, paddingTop: 8, borderTop: '1px solid var(--border)', fontSize: '0.78rem', color: 'var(--text-dim)', display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <div>
                    Subtotal: <strong style={{ color: 'var(--text)' }}>{formatMoney(itemizedSummary.subtotal, currency)}</strong>
                    {' · '}Tax{taxMode === 'pct' ? ` (${itemizedSummary.taxRate}%)` : ''}: <strong style={{ color: 'var(--text)' }}>{formatMoney(itemizedSummary.taxAmt, currency)}</strong>
                    {' · '}Tip{tipMode === 'pct' ? ` (${itemizedSummary.tipRate}%)` : ''}: <strong style={{ color: 'var(--text)' }}>{formatMoney(itemizedSummary.tipAmt, currency)}</strong>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
                    <span>
                      Computed total: <strong style={{ color: 'var(--text)' }}>{formatMoney(itemizedSummary.computedTotal, currency)}</strong>
                      {parseFloat(amount) > 0 && Math.abs(parseFloat(amount) - itemizedSummary.computedTotal) >= 0.01 && (
                        <span style={{ marginLeft: 6, color: 'var(--yellow, #eab308)' }}>
                          (bill {formatMoney(parseFloat(amount), currency)} — reconciled pro rata)
                        </span>
                      )}
                    </span>
                    {payers.length === 0 && (!parseFloat(amount) || Math.abs(parseFloat(amount) - itemizedSummary.computedTotal) >= 0.01) && (
                      <button
                        type="button"
                        className="btn btn-secondary btn-xs"
                        style={{ width: 'auto' }}
                        onClick={() => setAmount(itemizedSummary.computedTotal.toFixed(2))}
                      >
                        Use {formatMoney(itemizedSummary.computedTotal, currency)} as Amount
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}

          {splitType === 'shares' && effectiveSplitAmong.map(id => {
            const m = members?.find(m => m.id === id);
            return (
              <div key={id} className="share-section">
                <span className="member-dot" style={{ background: m?.color }} />
                <span style={{ flex: 1, fontWeight: 500 }}>{m?.name}</span>
                <NumberInput step="1" min="1" style={{ width: 120 }}
                  value={sharesInput[id] || '1'}
                  onChange={e => setSharesInput(prev => ({ ...prev, [id]: e.target.value }))} />
                <span style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>share{parseFloat(sharesInput[id]) !== 1 ? 's' : ''}</span>
              </div>
            );
          })}

          {splitType === 'nights' && (
            <>
              <div className="form-group">
                <label className="form-label">Mode</label>
                <div className="split-type-toggle">
                  <button type="button" className={`split-type-btn ${nightsMode === 'dates' ? 'active' : ''}`}
                    onClick={() => setNightsMode('dates')}>📅 Date range</button>
                  <button type="button" className={`split-type-btn ${nightsMode === 'count' ? 'active' : ''}`}
                    onClick={() => setNightsMode('count')}>🔢 Count</button>
                </div>
              </div>

              <div className="form-group">
                <label className="form-label">Calculation</label>
                <div className="split-type-toggle">
                  <button type="button" className={`split-type-btn ${calcMethod === 'proportional' ? 'active' : ''}`}
                    onClick={() => setCalcMethod('proportional')}>Proportional</button>
                  <button type="button" className={`split-type-btn ${calcMethod === 'daily' ? 'active' : ''}`}
                    onClick={() => setCalcMethod('daily')}>Daily Split</button>
                </div>
              </div>

              {nightsMode === 'dates' && (
                <div className="form-group">
                  <label className="form-label">Date range</label>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <input className="form-input" type="date" value={dateRangeStart} onChange={e => setDateRangeStart(e.target.value)} />
                    <span style={{ alignSelf: 'center', color: 'var(--text-muted)' }}>→</span>
                    <input className="form-input" type="date" value={dateRangeEnd} onChange={e => setDateRangeEnd(e.target.value)} />
                  </div>
                </div>
              )}

              {nightsMode === 'count' && (
                <div className="form-group">
                  <label className="form-label">Number of nights</label>
                  <NumberInput step="1" min="1" max="90" placeholder="e.g. 5" value={numNights} onChange={e => setNumNights(e.target.value)} />
                </div>
              )}

              {dayLabels.length > 0 && (
                <div className="form-group">
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
                    <label className="form-label" style={{ marginBottom: 0 }}>{t('exp.whoWasThere')}</label>
                    <button type="button" className="btn btn-ghost btn-xs"
                      onClick={() => setDaysInput(Object.fromEntries(effectiveSplitAmong.map(id => [id, [...dayLabels]])))}>Fill all</button>
                    <button type="button" className="btn btn-ghost btn-xs"
                      onClick={() => setDaysInput({})}>Clear</button>
                  </div>
                  <div style={{ overflowX: 'auto', borderRadius: 'var(--radius-xs)', border: '1px solid var(--border)' }}>
                    <table style={{ borderCollapse: 'collapse', width: '100%', fontSize: '0.76rem' }}>
                      <thead>
                        <tr style={{ background: 'var(--surface2)' }}>
                          <th style={{ padding: '6px 10px', textAlign: 'left', fontWeight: 600 }} />
                          {dayLabels.map(d => (
                            <th key={d} style={{ padding: '4px 3px', textAlign: 'center', fontSize: '0.6rem', writingMode: 'vertical-rl', fontWeight: 500, color: 'var(--text-dim)', width: 26 }}>
                              {fmtDayLabel(d)}
                            </th>
                          ))}
                          <th style={{ padding: '4px 8px', textAlign: 'center', fontSize: '0.65rem', fontWeight: 600, color: 'var(--text-dim)' }}>Days</th>
                        </tr>
                      </thead>
                      <tbody>
                        {effectiveSplitAmong.map(id => {
                          const m = members?.find(m => m.id === id);
                          const present = daysInput[id] || [];
                          const count = present.filter(d => dayLabels.includes(d)).length;
                          return (
                            <tr key={id} style={{ borderTop: '1px solid var(--border)' }}>
                              <td style={{ padding: '4px 10px', whiteSpace: 'nowrap', fontWeight: 500 }}>
                                <span className="member-dot" style={{ background: m?.color, display: 'inline-block', marginRight: 6 }} />{m?.name}
                              </td>
                              {dayLabels.map(d => (
                                <td key={d} style={{ padding: '2px', textAlign: 'center' }}>
                                  <input type="checkbox" checked={present.includes(d)} onChange={() => toggleDay(id, d)}
                                    style={{ width: 15, height: 15, accentColor: m?.color, cursor: 'pointer' }} />
                                </td>
                              ))}
                              <td style={{ padding: '4px 8px', textAlign: 'center', fontWeight: 700, fontSize: '0.78rem', color: count > 0 ? m?.color : 'var(--text-muted)' }}>
                                {count}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </>
          )}

          {splitType === 'exact' && (
            <>
              {isForeignCurrency && hasValidRate && (
                <div style={{ fontSize: '0.75rem', color: 'var(--text-dim)', marginBottom: 6 }}>
                  {t('currency.exactInBaseHint', {
                    base: baseCurrency,
                    total: formatMoney(
                      Math.round((payers.length > 0 ? payers.reduce((s, p) => s + (parseFloat(p.amount) || 0), 0) : (parseFloat(amount) || 0)) * parsedRate * 100) / 100,
                      baseCurrency
                    ),
                  })}
                </div>
              )}
              {effectiveSplitAmong.map(id => {
                const m = members?.find(m => m.id === id);
                return (
                  <div key={id} className="share-section">
                    <span className="member-dot" style={{ background: m?.color }} />
                    <span style={{ flex: 1, fontWeight: 500 }}>{m?.name}</span>
                    <NumberInput step="0.01" min="0" placeholder="0.00" style={{ width: 130 }}
                      value={exactAmounts[id] || ''}
                      onChange={e => setExactAmounts(prev => ({ ...prev, [id]: parseFloat(e.target.value) || 0 }))} />
                  </div>
                );
              })}
            </>
          )}

          {splitType === 'percentage' && effectiveSplitAmong.map(id => {
            const m = members?.find(m => m.id === id);
            return (
              <div key={id} className="share-section">
                <span className="member-dot" style={{ background: m?.color }} />
                <span style={{ flex: 1, fontWeight: 500 }}>{m?.name}</span>
                <NumberInput step="0.1" min="0" max="100" placeholder="0" style={{ width: 120 }}
                  value={percentages[id] || ''}
                  onChange={e => setPercentages(prev => ({ ...prev, [id]: parseFloat(e.target.value) || 0 }))} />
                <span style={{ fontSize: '0.85rem', color: 'var(--text-muted)', marginLeft: 4 }}>%</span>
              </div>
            );
          })}

          {Object.keys(finalPreview).length > 0 && (
            <>
              <div className="form-group" style={{ background: 'var(--surface2)', borderRadius: 'var(--radius-sm)', padding: 12, marginTop: 4 }}>
                <label className="form-label" style={{ fontSize: '0.72rem', marginBottom: 4 }}>
                  Split preview
                </label>
                {Object.entries(finalPreview).map(([id, share]) => {
                  const m = members?.find(m => m.id === id);
                  const pDays = splitType === 'nights' ? (daysInput[id] || []).filter(d => dayLabels.includes(d)).length : null;
                  const preTax = splitType === 'itemized' ? parseAmountExpression(itemizedItems[id]) : null;
                  const headedGroups = activeHeadSubgroups.filter(sg => (sg.head_ids || []).includes(id));
                  return (
                    <div key={id} style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.84rem', padding: '2px 0' }}>
                      <span>
                        <span className="member-dot" style={{ background: m?.color }} /> {m?.name || id}
                        {pDays != null && pDays > 0 && <span style={{ fontSize: '0.7rem', color: 'var(--text-muted)', marginLeft: 4 }}>({pDays}d)</span>}
                        {preTax > 0 && headedGroups.length === 0 && (
                          <span style={{ fontSize: '0.7rem', color: 'var(--text-muted)', marginLeft: 4 }}>(pre-tax {formatMoney(preTax, currency)})</span>
                        )}
                        {headedGroups.length > 0 && (
                          <span style={{ fontSize: '0.7rem', color: 'var(--text-muted)', marginLeft: 4 }}>
                            (covers {headedGroups.map(sg => sg.label).join(', ')})
                          </span>
                        )}
                      </span>
                      <span style={{ fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>{formatMoney(share, baseCurrency)}</span>
                    </div>
                  );
                })}
                <div style={{ borderTop: '1px solid var(--border)', marginTop: 6, paddingTop: 6, display: 'flex', justifyContent: 'space-between', fontWeight: 700, fontSize: '0.84rem' }}>
                  <span>Total</span>
                  <span>{formatMoney(Object.values(finalPreview).reduce((s, v) => s + v, 0), baseCurrency)}</span>
                </div>
              </div>

              {previewAndBreakdown.breakdown && (() => {
                const baseTotal = Object.values(finalPreview).reduce((s, v) => s + v, 0);
                return (
                <div className="breakdown">
                  <div className="breakdown-title">
                    {previewAndBreakdown.breakdown.method === 'daily' ? '🧮 Daily Split' : '🧮 Proportional'}
                  </div>
                  {previewAndBreakdown.breakdown.method === 'daily' && (() => {
                    const b = previewAndBreakdown.breakdown;
                    return <>
                      <div className="breakdown-summary">
                        {b.occupiedDayCount} occupied day{b.occupiedDayCount !== 1 ? 's' : ''} of {b.totalDays}
                        {' · '}<strong style={{ color: 'var(--text)' }}>{formatMoney(baseTotal, baseCurrency)} ÷ {b.occupiedDayCount} = {formatMoney(b.perDayCost, baseCurrency)}/day</strong>
                      </div>
                      {b.dayDetail.map(dd => (
                        <div key={dd.day} className="breakdown-line">
                          <strong style={{ color: 'var(--text)', fontWeight: 600 }}>{fmtDayLabel(dd.day)}</strong>: {dd.names.join(', ')}
                          {' — '}<span style={{ color: 'var(--text)' }}>{formatMoney(dd.perDayCost, baseCurrency)} ÷ {dd.count} = {formatMoney(dd.sharePerPerson, baseCurrency)} each</span>
                        </div>
                      ))}
                      {b.roundingNote && <div className="breakdown-note">⚡ {formatMoney(Math.abs(b.roundingNote.amount), baseCurrency)} {b.roundingNote.direction} {b.roundingNote.recipient} (rounding)</div>}
                    </>;
                  })()}
                  {previewAndBreakdown.breakdown.method === 'proportional' && (() => {
                    const b = previewAndBreakdown.breakdown;
                    return <>
                      <div className="breakdown-summary">
                        {b.totalPersonDays} person-days
                        {' · '}<strong style={{ color: 'var(--text)' }}>{formatMoney(baseTotal, baseCurrency)} ÷ {b.totalPersonDays} = {formatMoney(b.perOccupiedDay, baseCurrency)}/day</strong>
                      </div>
                      {b.personDetail.map(pd => (
                        <div key={pd.id} className="breakdown-line">
                          <strong style={{ color: 'var(--text)', fontWeight: 600 }}>{pd.name}</strong>: {pd.days}d × {formatMoney(pd.rate, baseCurrency)} = <strong style={{ color: 'var(--text)' }}>{formatMoney(pd.rounded, baseCurrency)}</strong>
                        </div>
                      ))}
                      {b.roundingNote && <div className="breakdown-note">⚡ {formatMoney(Math.abs(b.roundingNote.amount), baseCurrency)} {b.roundingNote.direction} {b.roundingNote.recipient} (rounding)</div>}
                    </>;
                  })()}
                </div>
                );
              })()}
            </>
          )}

          <div style={{ margin: '10px 0 8px' }}>
            <button
              type="button"
              className="btn btn-ghost btn-xs"
              style={{ width: 'auto', padding: '4px 10px', fontSize: '0.76rem' }}
              onClick={() => setShowDetails(v => !v)}
            >
              {showDetails ? '▾ Hide details' : '▸ More details'}
              {!showDetails && (
                <span style={{ color: 'var(--text-muted)', marginLeft: 6, fontWeight: 400 }}>
                  {[
                    notes.trim() ? 'Note' : null,
                    pendingFiles.length > 0 ? `${pendingFiles.length} file${pendingFiles.length > 1 ? 's' : ''}` : null,
                    date,
                  ].filter(Boolean).join(' · ')}
                </span>
              )}
            </button>
          </div>

          {showDetails && (
            <>
          <div className="form-group">
            <label className="form-label">{t('exp.notes')} <span style={{ color: 'var(--text-muted)', fontWeight: 400 }}>{t('profile.optional')}</span></label>
            <textarea className="form-input" placeholder={t('exp.notesPlaceholder')} value={notes}
              onChange={e => setNotes(e.target.value)} maxLength={500} rows={2}
              style={{ resize: 'vertical', minHeight: 44 }} />
          </div>

          {/* Attachments — server app only */}
          {features.attachments && AttachmentManager && isEditing && (
            <div className="form-group">
              <label className="form-label">{t('exp.receipts')}</label>
              <AttachmentManager {...attachmentProps} />
            </div>
          )}

          {features.attachments && !isEditing && (
            <div className="form-group">
              <label className="form-label">{t('exp.receipts')} <span style={{ color: 'var(--text-muted)', fontWeight: 400 }}>{t('profile.optional')}</span></label>
              {pendingFiles.length > 0 && (
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 8 }}>
                  {pendingFiles.map((file, i) => (
                    <div key={i} style={{ position: 'relative', width: 72, height: 72 }}>
                      {file.type.startsWith('image/') ? (
                        <img src={URL.createObjectURL(file)} alt={file.name}
                          style={{ width: 72, height: 72, objectFit: 'cover', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border)' }} />
                      ) : (
                        <div style={{ width: 72, height: 72, display: 'flex', alignItems: 'center', justifyContent: 'center',
                          background: 'var(--surface2)', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border)',
                          fontSize: '1.5rem', color: 'var(--text-muted)' }}>
                          📄
                        </div>
                      )}
                      <button type="button" onClick={() => setPendingFiles(prev => prev.filter((_, idx) => idx !== i))}
                        style={{ position: 'absolute', top: -4, right: -4, width: 18, height: 18, borderRadius: '50%',
                          background: 'var(--red)', color: '#fff', border: 'none', fontSize: '0.65rem',
                          cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
                        title="Remove">✕</button>
                      <div style={{ fontSize: '0.55rem', textAlign: 'center', marginTop: 2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {file.name}
                      </div>
                    </div>
                  ))}
                </div>
              )}
              <label style={{ cursor: 'pointer', display: 'inline-block' }}>
                <span className="btn btn-ghost btn-xs">{uploadingReceipts ? t('exp.uploading') : t('exp.attachFiles')}</span>
                <input type="file" accept="image/*,.pdf" onChange={e => {
                  const file = e.target.files[0];
                  if (file) setPendingFiles(prev => [...prev, file]);
                  e.target.value = '';
                }} style={{ display: 'none' }} disabled={uploadingReceipts} />
              </label>
            </div>
          )}

          <div className="form-group">
            <label className="form-label">{t('exp.date')}</label>
            <input className="form-input" type="date" value={date} onChange={e => setDate(e.target.value)} />
          </div>
            </>
          )}

          <div style={{ display: 'flex', gap: 10, marginTop: 8 }}>
            <button className="btn btn-secondary" type="button" onClick={onClose} style={{ flex: '0 0 auto', width: 'auto' }}>
              {t('common.cancel')}
            </button>
            <button className="btn btn-primary" type="submit" disabled={loading} style={{ flex: 1 }}>
              {loading ? t('exp.saving') : isEditing ? t('exp.saveChanges') : t('exp.saveExpense')}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

export default AddExpense;