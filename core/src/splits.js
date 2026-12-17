// @splitdumb/core — splits.js
// Shared split calculation logic. Pure functions, no DB, no transport.
// Extracted verbatim from server/splitCalc.js.

export const CATEGORIES = ['groceries', 'dining', 'transport', 'accommodation', 'entertainment', 'utilities', 'health'];
const MAX_NIGHTS = 366;

/**
 * Parse a simple non-negative monetary number or '+' addition expression
 * (e.g. "14.50 + 6 + 3.25" -> 23.75). Returns NaN on invalid input.
 */
export function parseAmountExpression(raw) {
  if (raw === undefined || raw === null) return 0;
  if (typeof raw === 'number') return Number.isFinite(raw) && raw >= 0 ? raw : NaN;
  const str = String(raw).trim();
  if (!str) return 0;
  if (!/^[0-9.+$\s]+$/.test(str)) return NaN;
  const parts = str.split('+').map(p => p.replace(/\$/g, '').trim()).filter(Boolean);
  if (parts.length === 0) return 0;
  let sum = 0;
  for (const part of parts) {
    const n = Number(part);
    if (!Number.isFinite(n) || n < 0) return NaN;
    sum += n;
  }
  return Math.round(sum * 100) / 100;
}

export function calculateSplits(type, amount, splitMemberIds, opts = {}) {
  const {
    sharesInput,
    nightsInput,
    nightsMode,
    dateRangeStart,
    dateRangeEnd,
    numNights,
    calcMethod,
    exactAmounts,
    percentages,
    itemizedInput,
  } = opts;

  const shares = {};
  const roundedAmount = Math.round(amount * 100) / 100;

  if (type === 'equal') {
    const sharePerPerson = Math.round((roundedAmount / splitMemberIds.length) * 100) / 100;
    const totalAllocated = Math.round(sharePerPerson * splitMemberIds.length * 100) / 100;
    // Remainder in integer cents; may be negative (over-allocated) — correct both signs
    const remainderCents = Math.round((roundedAmount - totalAllocated) * 100);
    splitMemberIds.forEach((mid, i) => {
      const adj = i < Math.abs(remainderCents) ? (remainderCents > 0 ? 0.01 : -0.01) : 0;
      shares[mid] = Math.round((sharePerPerson + adj) * 100) / 100;
    });

  } else if (type === 'shares') {
    if (!sharesInput) return { shares: {}, error: 'shares required for shares split type' };
    const totalShares = Object.entries(sharesInput)
      .filter(([mid]) => splitMemberIds.includes(mid))
      .reduce((sum, [, s]) => sum + Number(s), 0);
    if (totalShares <= 0) return { shares: {}, error: 'Total shares must be greater than 0' };
    let totalAllocated = 0;
    const included = Object.entries(sharesInput).filter(([mid]) => splitMemberIds.includes(mid));
    included.forEach(([mid, s]) => {
      const shareAmt = Math.round((Number(s) / totalShares) * roundedAmount * 100) / 100;
      shares[mid] = shareAmt;
      totalAllocated += shareAmt;
    });
    // Remainder in integer cents; may be negative (over-allocated) — correct both signs
    const remainderCents = Math.round((roundedAmount - totalAllocated) * 100);
    if (remainderCents !== 0) {
      const sortedByShareDesc = [...included].sort((a, b) => Number(b[1]) - Number(a[1]));
      const dir = remainderCents > 0 ? 0.01 : -0.01;
      for (let i = 0; i < Math.abs(remainderCents) && i < sortedByShareDesc.length; i++) {
        shares[sortedByShareDesc[i][0]] = Math.round((shares[sortedByShareDesc[i][0]] + dir) * 100) / 100;
      }
    }

  } else if (type === 'nights') {
    if (!nightsInput) return { shares: {}, error: 'nights required for nights split type' };

    const nMode = nightsMode || 'dates';
    let nightLabels = [];

    if (!dateRangeStart || !dateRangeEnd) {
      const nNights = numNights !== undefined ? Number(numNights) : (parseInt(Object.keys(nightsInput).filter(k => k.startsWith('Night ')).length, 10) || 0);
      if (!Number.isInteger(nNights) || nNights <= 0) return { shares: {}, error: 'date range or num_nights required' };
      if (nNights > MAX_NIGHTS) return { shares: {}, error: `Nights split cannot exceed ${MAX_NIGHTS} nights` };
      nightLabels = Array.from({ length: nNights }, (_, i) => `Night ${i + 1}`);
    } else {
      const startDate = new Date(dateRangeStart);
      const endDate = new Date(dateRangeEnd);
      if (Number.isNaN(startDate.getTime()) || Number.isNaN(endDate.getTime())) {
        return { shares: {}, error: 'Invalid date range' };
      }
      const nNights = Math.round((endDate - startDate) / (1000 * 60 * 60 * 24));
      if (nNights <= 0) return { shares: {}, error: 'date range must span at least 1 night' };
      if (nNights > MAX_NIGHTS) return { shares: {}, error: `Nights split cannot exceed ${MAX_NIGHTS} nights` };
      for (let d = new Date(startDate); d < endDate; d.setDate(d.getDate() + 1)) {
        nightLabels.push(d.toISOString().split('T')[0]);
      }
    }

    let occupiedDayCount = 0;
    nightLabels.forEach(label => {
      for (const [mid, labels] of Object.entries(nightsInput)) {
        if (splitMemberIds.includes(mid) && Array.isArray(labels) && labels.includes(label)) {
          occupiedDayCount++;
          break;
        }
      }
    });
    if (occupiedDayCount === 0) return { shares: {}, error: 'At least one person must be present on at least one day' };

    const nightShares = {};
    const calc = calcMethod || 'proportional';

    if (calc === 'daily') {
      const perDayCost = roundedAmount / occupiedDayCount;
      nightLabels.forEach(label => {
        const presentIds = [];
        for (const [mid, labels] of Object.entries(nightsInput)) {
          if (splitMemberIds.includes(mid) && labels.includes(label)) {
            presentIds.push(mid);
          }
        }
        if (presentIds.length === 0) return;
        const sharePerPerson = perDayCost / presentIds.length;
        presentIds.forEach(mid => {
          nightShares[mid] = (nightShares[mid] || 0) + sharePerPerson;
        });
      });
      for (const mid of Object.keys(nightShares)) {
        nightShares[mid] = Math.round(nightShares[mid] * 100) / 100;
      }
    } else {
      let totalOccupiedDays = 0;
      nightLabels.forEach(label => {
        for (const [mid, labels] of Object.entries(nightsInput)) {
          if (splitMemberIds.includes(mid) && labels.includes(label)) {
            totalOccupiedDays++;
          }
        }
      });
      if (totalOccupiedDays === 0) return { shares: {}, error: 'At least one person must be present on at least one day' };

      const perOccupiedDay = roundedAmount / totalOccupiedDays;
      splitMemberIds.forEach(mid => {
        const personDays = (nightsInput[mid] || []).filter(d => nightLabels.includes(d)).length;
        if (personDays > 0) {
          nightShares[mid] = Math.round(personDays * perOccupiedDay * 100) / 100;
        }
      });
    }

    let sumShares = Object.values(nightShares).reduce((s, v) => s + v, 0);
    let remainderCents = Math.round((roundedAmount - sumShares) * 100);
    if (remainderCents !== 0) {
      const sorted = splitMemberIds
        .map(mid => [mid, (nightsInput[mid] || []).length])
        .sort((a, b) => b[1] - a[1]);
      const dir = remainderCents > 0 ? 1 : -1;
      const steps = Math.abs(remainderCents);
      for (let i = 0; i < steps && i < sorted.length; i++) {
        nightShares[sorted[i][0]] = Math.round((nightShares[sorted[i][0]] + dir * 0.01) * 100) / 100;
      }
    }
    Object.assign(shares, nightShares);

  } else if (type === 'exact') {
    if (!exactAmounts) return { shares: {}, error: 'exact_amounts required for exact split type' };
    const total = Object.values(exactAmounts).reduce((sum, v) => sum + v, 0);
    if (Math.abs(total - roundedAmount) > 0.01) {
      return { shares: {}, error: `Split amounts must equal the total ($${roundedAmount.toFixed(2)}). Got $${total.toFixed(2)}` };
    }
    for (const [mid, val] of Object.entries(exactAmounts)) {
      if (!splitMemberIds.includes(mid)) return { shares: {}, error: `Member ${mid} not in split` };
      shares[mid] = val;
    }

  } else if (type === 'percentage') {
    if (!percentages) return { shares: {}, error: 'percentages required for percentage split type' };
    const totalPct = Object.values(percentages).reduce((sum, v) => sum + v, 0);
    if (Math.abs(totalPct - 100) > 0.01) {
      return { shares: {}, error: `Split percentages must add up to 100%. Got ${totalPct.toFixed(1)}%` };
    }
    for (const [mid, pct] of Object.entries(percentages)) {
      if (!splitMemberIds.includes(mid)) return { shares: {}, error: `Member ${mid} not in split` };
      shares[mid] = Math.round(roundedAmount * pct / 100 * 100) / 100;
    }
    // Per-share rounding can leave a residual of a few cents — distribute to largest shares
    const totalAllocated = Object.values(shares).reduce((s, v) => s + v, 0);
    const residualCents = Math.round((roundedAmount - totalAllocated) * 100);
    if (residualCents !== 0) {
      const sortedByShareDesc = [...splitMemberIds].sort((a, b) => (shares[b] || 0) - (shares[a] || 0));
      const dir = residualCents > 0 ? 0.01 : -0.01;
      for (let i = 0; i < Math.abs(residualCents) && i < sortedByShareDesc.length; i++) {
        shares[sortedByShareDesc[i]] = Math.round(((shares[sortedByShareDesc[i]] || 0) + dir) * 100) / 100;
      }
    }

  } else if (type === 'itemized') {
    if (!itemizedInput || typeof itemizedInput !== 'object') {
      return { shares: {}, error: 'itemized data required for itemized split type' };
    }
    const items = itemizedInput.items || {};
    if (typeof items !== 'object') {
      return { shares: {}, error: 'Per-person pre-tax prices are required for itemized split' };
    }
    const taxMode = itemizedInput.tax_mode === 'amt' ||
      (itemizedInput.tax_mode === undefined && itemizedInput.tax_amount !== undefined && itemizedInput.tax_rate === undefined)
      ? 'amt' : 'pct';
    const tipMode = itemizedInput.tip_mode === 'amt' ||
      (itemizedInput.tip_mode === undefined && itemizedInput.tip_amount !== undefined && itemizedInput.tip_rate === undefined)
      ? 'amt' : 'pct';
    const taxRate = Number(itemizedInput.tax_rate ?? 0);
    const tipRate = Number(itemizedInput.tip_rate ?? 0);
    const taxAmount = parseAmountExpression(itemizedInput.tax_amount);
    const tipAmount = parseAmountExpression(itemizedInput.tip_amount);

    if (taxMode === 'pct' && (!Number.isFinite(taxRate) || taxRate < 0 || taxRate > 100)) {
      return { shares: {}, error: 'Tax rate must be between 0% and 100%' };
    }
    if (taxMode === 'amt' && (Number.isNaN(taxAmount) || taxAmount < 0)) {
      return { shares: {}, error: 'Tax amount must be non-negative' };
    }
    if (tipMode === 'pct' && (!Number.isFinite(tipRate) || tipRate < 0 || tipRate > 200)) {
      return { shares: {}, error: 'Tip percentage must be between 0% and 200%' };
    }
    if (tipMode === 'amt' && (Number.isNaN(tipAmount) || tipAmount < 0)) {
      return { shares: {}, error: 'Tip amount must be non-negative' };
    }

    const preTaxByMember = {};
    for (const mid of splitMemberIds) {
      const val = parseAmountExpression(items[mid]);
      if (Number.isNaN(val) || val < 0) {
        return { shares: {}, error: 'Itemized prices must be non-negative numbers' };
      }
      if (val > 0) preTaxByMember[mid] = val;
    }

    // Add shared pre-tax items split equally among their participating members
    const sharedItems = Array.isArray(itemizedInput.shared_items) ? itemizedInput.shared_items : [];
    for (const si of sharedItems) {
      if (!si || typeof si !== 'object') continue;
      const amt = parseAmountExpression(si.amount);
      if (Number.isNaN(amt) || amt < 0) {
        return { shares: {}, error: 'Shared item amounts must be non-negative numbers' };
      }
      if (amt <= 0) continue;
      const rawParticipants = Array.isArray(si.member_ids) && si.member_ids.length > 0
        ? [...new Set(si.member_ids)]
        : splitMemberIds;
      for (const mid of rawParticipants) {
        if (!splitMemberIds.includes(mid)) {
          return { shares: {}, error: `Shared item member ${mid} is not in split` };
        }
      }
      const participants = rawParticipants;
      if (participants.length === 0) continue;
      const perPerson = amt / participants.length;
      for (const mid of participants) {
        preTaxByMember[mid] = (preTaxByMember[mid] || 0) + perPerson;
      }
    }

    const included = Object.entries(preTaxByMember).filter(([, v]) => v > 0);
    const subtotal = included.reduce((s, [, v]) => s + v, 0);
    if (subtotal <= 0) {
      return { shares: {}, error: 'Enter at least one pre-tax price greater than $0' };
    }
    let totalAllocated = 0;
    included.forEach(([mid, val]) => {
      const shareAmt = Math.round((val / subtotal) * roundedAmount * 100) / 100;
      shares[mid] = shareAmt;
      totalAllocated += shareAmt;
    });
    const remainderCents = Math.round((roundedAmount - totalAllocated) * 100);
    if (remainderCents !== 0) {
      const sortedByPreTaxDesc = [...included].sort((a, b) => b[1] - a[1]);
      const dir = remainderCents > 0 ? 0.01 : -0.01;
      for (let i = 0; i < Math.abs(remainderCents) && i < sortedByPreTaxDesc.length; i++) {
        const mid = sortedByPreTaxDesc[i][0];
        shares[mid] = Math.round((shares[mid] + dir) * 100) / 100;
      }
    }

  } else {
    return { shares: {}, error: `Unknown split type: ${type}` };
  }

  return { shares, error: null };
}

/**
 * Build nights_data JSON blob for storage
 */
export function buildNightsData(nightsInput, opts = {}) {
  const { nightsMode, dateRangeStart, dateRangeEnd, numNights, calcMethod } = opts;

  if (!dateRangeStart || !dateRangeEnd) {
    const rawNights = numNights !== undefined ? Number(numNights) : (parseInt(Object.keys(nightsInput).filter(k => k.startsWith('Night ')).length, 10) || 0);
    const nNights = Number.isInteger(rawNights) ? Math.max(0, Math.min(MAX_NIGHTS, rawNights)) : 0;
    return {
      json: JSON.stringify({ ...nightsInput, _num_nights: nNights, _mode: 'count', _calc: calcMethod || 'proportional' }),
      drStart: null,
      drEnd: null,
      nightLabels: Array.from({ length: nNights }, (_, i) => `Night ${i + 1}`),
    };
  }

  const startDate = new Date(dateRangeStart);
  const endDate = new Date(dateRangeEnd);
  const rawNights = (!Number.isNaN(startDate.getTime()) && !Number.isNaN(endDate.getTime()))
    ? Math.round((endDate - startDate) / (1000 * 60 * 60 * 24))
    : 0;
  const nNights = Math.max(0, Math.min(MAX_NIGHTS, rawNights));
  const nightLabels = [];
  if (nNights > 0) {
    const d = new Date(startDate);
    for (let i = 0; i < nNights; i++) {
      nightLabels.push(d.toISOString().split('T')[0]);
      d.setDate(d.getDate() + 1);
    }
  }

  return {
    json: JSON.stringify({ ...nightsInput, _num_nights: nNights, _mode: 'dates', _calc: calcMethod || 'proportional' }),
    drStart: dateRangeStart,
    drEnd: dateRangeEnd,
    nightLabels,
  };
}

/**
 * Roll up member shares for head-of-household subgroups.
 * Each subgroup with non-empty head_ids consolidates its members' shares
 * and splits that subgroup total equally among its head_ids (exact cents).
 */
export function applySubgroupHeads(shares, headSubgroups) {
  const result = { ...shares };
  if (!Array.isArray(headSubgroups) || headSubgroups.length === 0) return result;

  const consumed = new Set();
  const additionsCents = {};

  for (const sg of headSubgroups) {
    const memberIds = Array.isArray(sg?.member_ids) ? [...new Set(sg.member_ids)] : [];
    const headIds = Array.isArray(sg?.head_ids) ? [...new Set(sg.head_ids)] : [];
    if (memberIds.length === 0 || headIds.length === 0) continue;

    let groupTotalCents = 0;
    let touched = false;
    for (const mid of memberIds) {
      if (!consumed.has(mid) && Object.prototype.hasOwnProperty.call(result, mid)) {
        groupTotalCents += Math.round((Number(result[mid]) || 0) * 100);
        delete result[mid];
        consumed.add(mid);
        touched = true;
      }
    }
    if (!touched || groupTotalCents === 0) continue;

    const baseCents = Math.floor(groupTotalCents / headIds.length);
    const remCents = groupTotalCents - baseCents * headIds.length;
    headIds.forEach((hid, i) => {
      const addCents = baseCents + (i < remCents ? 1 : 0);
      additionsCents[hid] = (additionsCents[hid] || 0) + addCents;
    });
  }

  for (const [hid, addCents] of Object.entries(additionsCents)) {
    const existingCents = Math.round((Number(result[hid]) || 0) * 100);
    result[hid] = (existingCents + addCents) / 100;
  }
  return result;
}