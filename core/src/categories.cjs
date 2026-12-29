"use strict";
const CATEGORIES = ['groceries','dining','transport','accommodation','entertainment','utilities','health'];
const CATEGORY_MAP = {
  groceries: { label: 'Groceries', color: 'var(--green)' },
  dining: { label: 'Dining', color: 'var(--amber)' },
  transport: { label: 'Transport', color: '#3b82f6' },
  accommodation: { label: 'Accommodation', color: '#6366f1' },
  entertainment: { label: 'Entertainment', color: '#ec4899' },
  utilities: { label: 'Utilities', color: '#0891b2' },
  health: { label: 'Health', color: 'var(--red)' },
};
module.exports = { CATEGORIES, CATEGORY_MAP };
