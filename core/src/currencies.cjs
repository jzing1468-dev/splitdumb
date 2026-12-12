// @splitdumb/core — currencies.cjs
// Shared currency metadata, validation helpers, and money formatting.
'use strict';

const DEFAULT_CURRENCY = 'USD';

const CURRENCIES = [
  { code: 'USD', symbol: '$', name: 'US Dollar' },
  { code: 'EUR', symbol: '€', name: 'Euro' },
  { code: 'GBP', symbol: '£', name: 'British Pound' },
  { code: 'JPY', symbol: '¥', name: 'Japanese Yen' },
  { code: 'CAD', symbol: 'CA$', name: 'Canadian Dollar' },
  { code: 'AUD', symbol: 'A$', name: 'Australian Dollar' },
  { code: 'CHF', symbol: 'CHF ', name: 'Swiss Franc' },
  { code: 'CNY', symbol: '¥', name: 'Chinese Yuan' },
  { code: 'HKD', symbol: 'HK$', name: 'Hong Kong Dollar' },
  { code: 'TWD', symbol: 'NT$', name: 'Taiwan Dollar' },
  { code: 'KRW', symbol: '₩', name: 'South Korean Won' },
  { code: 'SGD', symbol: 'S$', name: 'Singapore Dollar' },
  { code: 'THB', symbol: '฿', name: 'Thai Baht' },
  { code: 'MXN', symbol: 'MX$', name: 'Mexican Peso' },
  { code: 'INR', symbol: '₹', name: 'Indian Rupee' },
  { code: 'NZD', symbol: 'NZ$', name: 'New Zealand Dollar' },
  { code: 'SEK', symbol: 'kr ', name: 'Swedish Krona' },
  { code: 'NOK', symbol: 'kr ', name: 'Norwegian Krone' },
  { code: 'BRL', symbol: 'R$', name: 'Brazilian Real' },
  { code: 'VND', symbol: '₫', name: 'Vietnamese Dong' },
  { code: 'PHP', symbol: '₱', name: 'Philippine Peso' },
  { code: 'MYR', symbol: 'RM', name: 'Malaysian Ringgit' },
  { code: 'IDR', symbol: 'Rp', name: 'Indonesian Rupiah' },
];

const CURRENCY_MAP = Object.fromEntries(CURRENCIES.map(c => [c.code, c]));

const ZERO_DECIMAL_CURRENCIES = new Set(['JPY', 'KRW', 'VND', 'IDR']);

function normalizeCurrencyCode(code) {
  return typeof code === 'string' ? code.trim().toUpperCase() : '';
}

function isValidCurrencyCode(code) {
  return /^[A-Z]{3}$/.test(normalizeCurrencyCode(code));
}

function getCurrencySymbol(code) {
  const norm = normalizeCurrencyCode(code) || DEFAULT_CURRENCY;
  const entry = CURRENCY_MAP[norm];
  return entry ? entry.symbol : `${norm} `;
}

function formatMoney(amount, currency = DEFAULT_CURRENCY) {
  if (amount == null || !Number.isFinite(Number(amount))) return '';
  const num = Number(amount);
  const norm = normalizeCurrencyCode(currency) || DEFAULT_CURRENCY;
  const sym = getCurrencySymbol(norm);
  const abs = Math.abs(num);
  const decimals = ZERO_DECIMAL_CURRENCIES.has(norm) && Math.abs(abs - Math.round(abs)) < 0.005 ? 0 : 2;
  const sign = num < -0.005 ? '−' : '';
  return `${sign}${sym}${abs.toFixed(decimals)}`;
}

function formatSignedMoney(amount, currency = DEFAULT_CURRENCY) {
  if (amount == null || !Number.isFinite(Number(amount))) return '';
  const num = Number(amount);
  const norm = normalizeCurrencyCode(currency) || DEFAULT_CURRENCY;
  const sym = getCurrencySymbol(norm);
  const abs = Math.abs(num);
  const decimals = ZERO_DECIMAL_CURRENCIES.has(norm) && Math.abs(abs - Math.round(abs)) < 0.005 ? 0 : 2;
  const sign = num < -0.005 ? '−' : num > 0.005 ? '+' : '';
  return `${sign}${sym}${abs.toFixed(decimals)}`;
}

module.exports = {
  DEFAULT_CURRENCY,
  CURRENCIES,
  CURRENCY_MAP,
  normalizeCurrencyCode,
  isValidCurrencyCode,
  getCurrencySymbol,
  formatMoney,
  formatSignedMoney,
};
