# @splitdumb/core

Pure-logic package for SplitDumb. No transport, storage, server, or browser dependencies.

## Modules

Every module is shipped in both ESM (`.js`) and CommonJS (`.cjs`) formats with matching logic:

- `splits` — `calculateSplits()`, `buildNightsData()`, `applySubgroupHeads()`, `parseAmountExpression()`
- `debts` — `calculateSimplifiedDebts()` (affinity-guided minimal transfers)
- `currencies` — `CURRENCIES`, `DEFAULT_CURRENCY`, `formatMoney()`, `formatSignedMoney()`, `getCurrencySymbol()`
- `colors` — `nameToColor()` and `nextColorForGroup()`
- `categories` — Expense category constants and `CATEGORY_MAP`
- `validators` — Input validators for groups, members, expenses, settlements, notes, stay, travel plans, lists, list items, subgroups, currencies, and exchange rates

## Usage

```js
// CommonJS (server)
const { calculateSplits, calculateSimplifiedDebts } = require('@splitdumb/core');

// ESM (client / ui / p2p)
import { calculateSplits } from '@splitdumb/core/splits';
```
