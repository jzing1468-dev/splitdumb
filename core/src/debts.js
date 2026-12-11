// @splitdumb/core — debts.js
// Calculate simplified debts (who owes whom). Pure function — no DB access.

/**
 * @param {Array<{id: string, name: string}>} members
 * @param {Array<{id: string, payer_id: string, amount: number, payers_data: string|null}>} expenses
 * @param {Array<{expense_id: string, member_id: string, share: number}>} expenseSplits
 * @param {Array<{from_id: string, to_id: string, amount: number}>} settlements
 */
export function calculateSimplifiedDebts(members, expenses, expenseSplits, settlements) {
  const balances = {};
  members.forEach(m => { balances[m.id] = 0; });

  const directOwed = {};
  const addDirect = (fromId, toId, amt) => {
    if (!fromId || !toId || fromId === toId || amt <= 0.005) return;
    if (!directOwed[fromId]) directOwed[fromId] = {};
    directOwed[fromId][toId] = (directOwed[fromId][toId] || 0) + amt;
  };
  const subDirect = (fromId, toId, amt) => {
    if (!fromId || !toId || fromId === toId || amt <= 0.005) return;
    if (directOwed[fromId] && directOwed[fromId][toId]) {
      directOwed[fromId][toId] = Math.max(0, directOwed[fromId][toId] - amt);
    }
  };
  const getDirect = (fromId, toId) => (directOwed[fromId] && directOwed[fromId][toId]) || 0;

  const expensePayers = {};
  expenses.forEach(exp => {
    let payers;
    if (exp.payers_data) {
      try {
        const parsed = JSON.parse(exp.payers_data);
        if (Array.isArray(parsed) && parsed.length > 0) {
          payers = parsed.map(p => ({ member_id: p.member_id, amount: Number(p.amount) }));
        }
      } catch { /* fall through */ }
    }
    if (!payers) {
      payers = [{ member_id: exp.payer_id, amount: Number(exp.amount) }];
    }
    payers.forEach(p => {
      balances[p.member_id] = (balances[p.member_id] || 0) + p.amount;
    });
    const total = Number(exp.amount) || payers.reduce((s, p) => s + p.amount, 0);
    expensePayers[exp.id] = { payers, total };
  });

  expenseSplits.forEach(s => {
    balances[s.member_id] = (balances[s.member_id] || 0) - s.share;
    const ep = expensePayers[s.expense_id];
    if (ep && ep.total > 0.005 && s.share > 0.005) {
      ep.payers.forEach(p => {
        if (p.member_id !== s.member_id && p.amount > 0.005) {
          addDirect(s.member_id, p.member_id, s.share * (p.amount / ep.total));
        }
      });
    }
  });

  settlements.forEach(s => {
    balances[s.from_id] = (balances[s.from_id] || 0) + s.amount;
    balances[s.to_id] = (balances[s.to_id] || 0) - s.amount;
    subDirect(s.from_id, s.to_id, s.amount);
  });

  const creditors = [];
  const debtors = [];
  Object.entries(balances).forEach(([id, bal]) => {
    if (bal > 0.005) creditors.push({ id, amount: Math.round(bal * 100) / 100 });
    else if (bal < -0.005) debtors.push({ id, amount: Math.round(Math.abs(bal) * 100) / 100 });
  });

  creditors.sort((a, b) => b.amount - a.amount || a.id.localeCompare(b.id));
  debtors.sort((a, b) => b.amount - a.amount || a.id.localeCompare(b.id));

  const transactions = [];

  // Pass 1: exact 1-to-1 matches first (prefer higher direct-expense affinity on ties)
  const matchedCred = new Set();
  const matchedDebt = new Set();
  for (let d = 0; d < debtors.length; d++) {
    if (debtors[d].amount <= 0.01) continue;
    let bestC = -1;
    let bestAff = -1;
    for (let c = 0; c < creditors.length; c++) {
      if (matchedCred.has(c)) continue;
      if (Math.abs(debtors[d].amount - creditors[c].amount) < 0.005) {
        const aff = getDirect(debtors[d].id, creditors[c].id);
        if (bestC === -1 || aff > bestAff + 0.005) {
          bestC = c;
          bestAff = aff;
        }
      }
    }
    if (bestC !== -1) {
      transactions.push({ from: debtors[d].id, to: creditors[bestC].id, amount: debtors[d].amount });
      matchedDebt.add(d);
      matchedCred.add(bestC);
    }
  }

  const remCred = creditors.filter((_, idx) => !matchedCred.has(idx));
  const remDebt = debtors.filter((_, idx) => !matchedDebt.has(idx));

  // Pass 2: global highest-affinity pair first — match the remaining (debtor, creditor)
  // pair with the highest remaining directOwed (after subtracting settlements), falling
  // back to the largest transfer when no direct affinity remains
  while (true) {
    let dIdx = -1;
    let cIdx = -1;
    let bestAff = -1;
    let bestAmt = -1;
    for (let j = 0; j < remDebt.length; j++) {
      if (remDebt[j].amount < 0.01) continue;
      for (let i = 0; i < remCred.length; i++) {
        if (remCred[i].amount < 0.01) continue;
        const aff = getDirect(remDebt[j].id, remCred[i].id);
        const amt = Math.min(remDebt[j].amount, remCred[i].amount);
        if (
          dIdx === -1
          || aff > bestAff + 0.005
          || (Math.abs(aff - bestAff) <= 0.005 && (
            amt > bestAmt + 0.005
            || (Math.abs(amt - bestAmt) <= 0.005 && (
              remDebt[j].id.localeCompare(remDebt[dIdx].id) < 0
              || (remDebt[j].id === remDebt[dIdx].id && remCred[i].id.localeCompare(remCred[cIdx].id) < 0)
            ))
          ))
        ) {
          dIdx = j;
          cIdx = i;
          bestAff = aff;
          bestAmt = amt;
        }
      }
    }
    if (dIdx === -1) break;

    const debtor = remDebt[dIdx];
    const creditor = remCred[cIdx];
    const amount = Math.round(Math.min(creditor.amount, debtor.amount) * 100) / 100;
    if (amount > 0.01) {
      transactions.push({ from: debtor.id, to: creditor.id, amount });
    }
    creditor.amount = Math.round((creditor.amount - amount) * 100) / 100;
    debtor.amount = Math.round((debtor.amount - amount) * 100) / 100;
  }

  const memberMap = {};
  members.forEach(m => { memberMap[m.id] = m.name; });

  return {
    balances: Object.fromEntries(
      Object.entries(balances).map(([id, bal]) => [
        id,
        { name: memberMap[id] || 'Unknown', balance: Math.round(bal * 100) / 100 }
      ])
    ),
    transactions: transactions.map(t => ({
      from: { id: t.from, name: memberMap[t.from] },
      to: { id: t.to, name: memberMap[t.to] },
      amount: t.amount
    }))
  };
}