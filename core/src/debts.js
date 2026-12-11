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

  expenses.forEach(exp => {
    if (exp.payers_data) {
      try {
        const payers = JSON.parse(exp.payers_data);
        payers.forEach(p => {
          balances[p.member_id] = (balances[p.member_id] || 0) + Number(p.amount);
        });
      } catch { balances[exp.payer_id] = (balances[exp.payer_id] || 0) + exp.amount; }
    } else {
      balances[exp.payer_id] = (balances[exp.payer_id] || 0) + exp.amount;
    }
  });

  expenseSplits.forEach(s => {
    balances[s.member_id] = (balances[s.member_id] || 0) - s.share;
  });

  settlements.forEach(s => {
    balances[s.from_id] = (balances[s.from_id] || 0) + s.amount;
    balances[s.to_id] = (balances[s.to_id] || 0) - s.amount;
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

  // Pass 1: exact 1-to-1 matches first for simpler, fewer-split attribution
  const matchedCred = new Set();
  const matchedDebt = new Set();
  for (let d = 0; d < debtors.length; d++) {
    for (let c = 0; c < creditors.length; c++) {
      if (matchedCred.has(c)) continue;
      if (Math.abs(debtors[d].amount - creditors[c].amount) < 0.005 && debtors[d].amount > 0.01) {
        transactions.push({ from: debtors[d].id, to: creditors[c].id, amount: debtors[d].amount });
        matchedDebt.add(d);
        matchedCred.add(c);
        break;
      }
    }
  }

  const remCred = creditors.filter((_, idx) => !matchedCred.has(idx));
  const remDebt = debtors.filter((_, idx) => !matchedDebt.has(idx));

  // Pass 2: greedy matching for remaining balances
  let i = 0, j = 0;
  while (i < remCred.length && j < remDebt.length) {
    const amount = Math.round(Math.min(remCred[i].amount, remDebt[j].amount) * 100) / 100;
    if (amount > 0.01) {
      transactions.push({ from: remDebt[j].id, to: remCred[i].id, amount });
    }
    remCred[i].amount = Math.round((remCred[i].amount - amount) * 100) / 100;
    remDebt[j].amount = Math.round((remDebt[j].amount - amount) * 100) / 100;
    if (remCred[i].amount < 0.01) i++;
    if (remDebt[j].amount < 0.01) j++;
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