/**
 * Pure helpers for computing per-member settlement readiness status from
 * group ledger state. Zero side effects; safe to share across UI & tests.
 */

export function parseDbTimestampMs(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value !== 'string' || !value.trim()) return null;
  const trimmed = value.trim();
  const match = trimmed.match(/^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})$/);
  const iso = match ? `${match[1]}T${match[2]}.000Z` : trimmed;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

export function formatRelativeTime(ms, t, nowMs = Date.now()) {
  if (!Number.isFinite(ms)) return '';
  const diffSec = Math.max(0, Math.floor((nowMs - ms) / 1000));
  if (diffSec < 60) return t('time.justNow');
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return t('time.minsAgo', { count: diffMin });
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return t('time.hoursAgo', { count: diffHr });
  const diffDays = Math.floor(diffHr / 24);
  return t('time.daysAgo', { count: diffDays });
}

export function computeSettlementReadiness({
  members = [],
  subgroups = [],
  expenses = [],
  settlements = [],
  transactions = [],
  expensesUpdatedAt = null,
} = {}) {
  const memberById = {};
  for (const m of members) {
    if (m?.id) memberById[m.id] = m;
  }

  // Collect every member who actually paid for at least one expense
  const payerMemberIds = new Set();
  for (const e of expenses) {
    let handledMulti = false;
    const rawPayers = e?.payers_data ?? e?.payersData;
    if (rawPayers) {
      try {
        const parsed = typeof rawPayers === 'string' ? JSON.parse(rawPayers) : rawPayers;
        if (Array.isArray(parsed) && parsed.length > 0) {
          for (const p of parsed) {
            const pid = p?.member_id || p?.memberId;
            if (pid && Number(p?.amount) > 0) payerMemberIds.add(pid);
          }
          handledMulti = true;
        }
      } catch {
        // Fall through to single payer_id
      }
    }
    if (!handledMulti) {
      const pid = e?.payer_id || e?.payerId;
      if (pid) payerMemberIds.add(pid);
    }
  }

  // Map non-head subgroup members to valid covering heads
  const coverageByMemberId = {};
  for (const sg of subgroups) {
    const validHeads = [...new Set(Array.isArray(sg?.head_ids) ? sg.head_ids : [])].filter(
      hid => Boolean(memberById[hid])
    );
    if (validHeads.length === 0) continue;
    for (const mid of (Array.isArray(sg?.member_ids) ? sg.member_ids : [])) {
      if (validHeads.includes(mid) || !memberById[mid]) continue;
      if (!coverageByMemberId[mid]) {
        coverageByMemberId[mid] = { headIds: [], labels: [] };
      }
      for (const hid of validHeads) {
        if (!coverageByMemberId[mid].headIds.includes(hid)) {
          coverageByMemberId[mid].headIds.push(hid);
        }
      }
      if (sg?.label && !coverageByMemberId[mid].labels.includes(sg.label)) {
        coverageByMemberId[mid].labels.push(sg.label);
      }
    }
  }

  const trackedMembers = [];
  const coveredDependents = [];
  for (const m of members) {
    const cov = coverageByMemberId[m.id];
    const isAutoDependent = Boolean(cov && cov.headIds.length > 0 && !payerMemberIds.has(m.id));
    if (isAutoDependent) {
      const headNames = cov.headIds.map(hid => memberById[hid]?.name).filter(Boolean).join(', ');
      const confirmedHeadIds = cov.headIds.filter(hid => Boolean(memberById[hid]?.expenses_done_at));
      const confirmedHeadNames = confirmedHeadIds.map(hid => memberById[hid]?.name).filter(Boolean).join(', ');
      const headDone = confirmedHeadIds.length > 0;
      coveredDependents.push({
        member: m,
        headIds: cov.headIds,
        headNames,
        confirmedHeadNames,
        label: cov.labels.join(', '),
        headDone,
        directlyDone: Boolean(m.expenses_done_at),
      });
    } else {
      trackedMembers.push(m);
    }
  }

  const confirmedMembers = trackedMembers.filter(m => Boolean(m.expenses_done_at));
  const unconfirmedMembers = trackedMembers.filter(m => !m.expenses_done_at);

  let expensesUpdatedMs = parseDbTimestampMs(expensesUpdatedAt);
  if (expensesUpdatedMs === null && expenses.length > 0) {
    for (const e of expenses) {
      const ms = parseDbTimestampMs(e?.created_at || e?.createdAt);
      if (ms !== null && (expensesUpdatedMs === null || ms > expensesUpdatedMs)) {
        expensesUpdatedMs = ms;
      }
    }
  }

  let maxDoneMs = null;
  for (const m of confirmedMembers) {
    const ms = parseDbTimestampMs(m.expenses_done_at);
    if (ms !== null && (maxDoneMs === null || ms > maxDoneMs)) {
      maxDoneMs = ms;
    }
  }

  let latestSettlementMs = null;
  let pendingCount = 0;
  let disputedCount = 0;
  for (const s of settlements) {
    if (s?.status === 'pending') pendingCount += 1;
    else if (s?.status === 'disputed') disputedCount += 1;
    const ms = parseDbTimestampMs(s?.created_at || s?.createdAt);
    if (ms !== null && (latestSettlementMs === null || ms > latestSettlementMs)) {
      latestSettlementMs = ms;
    }
  }

  const hasExpenses = expenses.length > 0;
  const allConfirmed = trackedMembers.length > 0 && unconfirmedMembers.length === 0;
  const allSettled = hasExpenses && transactions.length === 0 && pendingCount === 0 && disputedCount === 0 && (settlements.length > 0 || allConfirmed);
  const changedAfterAllConfirmed = Boolean(
    allConfirmed && expensesUpdatedMs !== null && maxDoneMs !== null && expensesUpdatedMs > maxDoneMs
  );
  const acknowledgedAfterUpdate = Boolean(
    allConfirmed && expensesUpdatedMs !== null && maxDoneMs !== null && maxDoneMs >= expensesUpdatedMs
  );
  const changedAfterSettlement = Boolean(
    settlements.length > 0 && expensesUpdatedMs !== null && latestSettlementMs !== null && expensesUpdatedMs > latestSettlementMs && !acknowledgedAfterUpdate
  );
  const hasNewExpenseAlert = !allSettled && (changedAfterAllConfirmed || changedAfterSettlement);

  let phase = 'collecting';
  if (!hasExpenses) phase = 'empty';
  else if (allSettled) phase = 'settled';
  else if (allConfirmed && !hasNewExpenseAlert) phase = 'ready';
  else if (allConfirmed && hasNewExpenseAlert) phase = 'ready_updated';
  else if (!allConfirmed && hasNewExpenseAlert) phase = 'collecting_updated';

  return {
    phase,
    trackedMembers,
    confirmedMembers,
    unconfirmedMembers,
    coveredDependents,
    payerMemberIds,
    allConfirmed,
    allSettled,
    hasNewExpenseAlert,
    changedAfterAllConfirmed,
    changedAfterSettlement,
    expensesUpdatedMs,
    maxDoneMs,
    latestSettlementMs,
  };
}
