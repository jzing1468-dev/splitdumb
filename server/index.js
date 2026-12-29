const express = require('express');
const cors = require('cors');
const { v4: uuidv4 } = require('uuid');
const {
  COOKIE_NAME, ACCESS_COOKIE_NAME, AUTH_SERVICE,
  requireAdmin, requireAdminCapable, requireAuth, parseCookies, verifySession,
  getSessionUser, getAdminSession, isMaster, isAdminCapable,
  mergeGroupAccessMap, signGroupAccessCookie,
  verifyGroupAccessCookie, buildAccessCookieHeader,
} = require('./auth');
const { init: initDb, prepare, exec: execDb, runOnce, getOnce, allOnce, transaction, saveDb, isBusyError, close: closeDb } = require('./db');

const asyncRoute = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const BUSY_ERROR_MSG = 'Database is temporarily busy, please try again';

function unlinkFilesBestEffort(paths) {
  for (const p of paths) {
    if (p && isInsideUploadDir(p)) {
      try { fs.unlinkSync(p); } catch {}
    }
  }
}
const { calculateSplits, buildNightsData, applySubgroupHeads, CATEGORIES } = require('./splitCalc');
const { calculateSimplifiedDebts, nameToColor, nextColorForGroup, validateNote, validateNotePatch,
  validateStay, validateTravelPlan, validateList, validateListPatch, validateListItem, validateListItemPatch,
  validateSubgroup, validateCurrency, validateExchangeRate,
  DEFAULT_CURRENCY, normalizeCurrencyCode, formatMoney,
  LIST_KINDS, TRAVEL_STATUSES } = require('@splitdumb/core');
const { extractMembersFromImage, ALLOWED_OCR_MODES } = require('./memberOcr');
const multer = require('multer');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');

// Multer config for receipt uploads
const UPLOAD_DIR = path.resolve(__dirname, 'uploads');
const ALLOWED_UPLOAD_EXTS = new Set(['.jpg', '.jpeg', '.png', '.gif', '.webp', '.pdf']);
const ALLOWED_UPLOAD_MIMES = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'application/pdf']);
const ALLOWED_OCR_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp']);
const ALLOWED_OCR_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const MAX_ATTACHMENTS_PER_EXPENSE = 10;
const MAX_ATTACHMENTS_PER_GROUP = 50;
const MAX_EXPENSE_DESCRIPTION_LEN = 200;
const MAX_GROUP_MEMBERS = 100;

const storage = multer.diskStorage({
  // Created lazily so importing the app (e.g. in tests) never touches the disk.
  destination: (req, file, cb) => {
    fs.mkdirSync(UPLOAD_DIR, { recursive: true });
    cb(null, UPLOAD_DIR);
  },
  filename: (req, file, cb) => {
    const rawExt = path.extname(file.originalname || '').toLowerCase();
    const safeExt = ALLOWED_UPLOAD_EXTS.has(rawExt) ? rawExt : '';
    cb(null, `${uuidv4()}-${Date.now()}${safeExt}`);
  },
});
const upload = multer({
  storage,
  limits: { fileSize: 10 * 1024 * 1024 }, // 10MB
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    const mime = (file.mimetype || '').toLowerCase();
    if (ALLOWED_UPLOAD_EXTS.has(ext) && ALLOWED_UPLOAD_MIMES.has(mime)) {
      cb(null, true);
    } else {
      const err = new Error('Only JPG, PNG, GIF, WebP images and PDFs are allowed');
      err.code = 'INVALID_FILE_TYPE';
      cb(err);
    }
  },
});

const memberImageStorage = multer.diskStorage({
  destination: (req, file, cb) => {
    fs.mkdirSync(UPLOAD_DIR, { recursive: true });
    cb(null, UPLOAD_DIR);
  },
  filename: (req, file, cb) => {
    const rawExt = path.extname(file.originalname || '').toLowerCase();
    const safeExt = ALLOWED_OCR_EXTS.has(rawExt) ? rawExt : '';
    cb(null, `ocr-${uuidv4()}-${Date.now()}${safeExt}`);
  },
});
const memberImageUpload = multer({
  storage: memberImageStorage,
  limits: { fileSize: 10 * 1024 * 1024 }, // 10MB
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    const mime = (file.mimetype || '').toLowerCase();
    if (ALLOWED_OCR_EXTS.has(ext) && ALLOWED_OCR_MIMES.has(mime)) {
      cb(null, true);
    } else {
      const err = new Error('Only JPG, PNG, and WebP images are allowed');
      err.code = 'INVALID_FILE_TYPE';
      cb(err);
    }
  },
});

function matchesUploadMagicBytes(filePath, mimetype) {
  let fd = null;
  try {
    fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(12);
    const bytesRead = fs.readSync(fd, buf, 0, 12, 0);
    const mime = (mimetype || '').toLowerCase();
    if (mime === 'image/jpeg') {
      return bytesRead >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
    }
    if (mime === 'image/png') {
      return bytesRead >= 8 &&
        buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 &&
        buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a;
    }
    if (mime === 'image/gif') {
      if (bytesRead < 6) return false;
      const head = buf.subarray(0, 6).toString('ascii');
      return head === 'GIF87a' || head === 'GIF89a';
    }
    if (mime === 'image/webp') {
      return bytesRead >= 12 &&
        buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
        buf.subarray(8, 12).toString('ascii') === 'WEBP';
    }
    if (mime === 'application/pdf') {
      return bytesRead >= 5 && buf.subarray(0, 5).toString('ascii') === '%PDF-';
    }
    return false;
  } catch {
    return false;
  } finally {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch {}
    }
  }
}

function getClientIp(req) {
  const cfIp = req.headers['cf-connecting-ip'];
  if (typeof cfIp === 'string' && cfIp.trim()) return cfIp.trim();
  const xff = req.headers['x-forwarded-for'];
  if (typeof xff === 'string' && xff.trim()) return xff.split(',')[0].trim();
  return req.socket?.remoteAddress || 'unknown';
}

function createRateLimiter({ windowMs, max }) {
  const buckets = new Map();
  const MAX_KEYS = 5000;
  function prune(now) {
    if (buckets.size < MAX_KEYS) return;
    for (const [k, stamps] of buckets) {
      const fresh = stamps.filter(t => now - t < windowMs);
      if (fresh.length === 0) buckets.delete(k);
      else buckets.set(k, fresh);
    }
  }
  return {
    isLimited(key) {
      if (process.env.RATE_LIMIT_DISABLED === '1') return false;
      const now = Date.now();
      const stamps = (buckets.get(key) || []).filter(t => now - t < windowMs);
      if (stamps.length === 0) buckets.delete(key);
      else buckets.set(key, stamps);
      return stamps.length >= max;
    },
    hit(key) {
      if (process.env.RATE_LIMIT_DISABLED === '1') return false;
      const now = Date.now();
      prune(now);
      const stamps = (buckets.get(key) || []).filter(t => now - t < windowMs);
      stamps.push(now);
      buckets.set(key, stamps);
      return stamps.length > max;
    },
    reset() {
      buckets.clear();
    },
  };
}

const missingGroupLimiter = createRateLimiter({ windowMs: 5 * 60 * 1000, max: 30 });
const uploadLimiter = createRateLimiter({ windowMs: 10 * 60 * 1000, max: 30 });
const exchangeRateLimiter = createRateLimiter({ windowMs: 15 * 60 * 1000, max: 60 });
const inviteLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: Math.max(1, Number(process.env.INVITE_RATE_LIMIT) || 20),
});

const ARCHIVE_INACTIVITY_DAYS = Math.max(1, Number(process.env.GROUP_ARCHIVE_DAYS) || 90);
const LIFECYCLE_AUDIT_ACTIONS = new Set(['archive', 'reopen', 'settings', 'invite_rotate', 'access_revoke']);

function normalizeDbTime(value) {
  if (typeof value !== 'string') return value ?? null;
  const m = value.match(/^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})$/);
  if (m) return `${m[1]}T${m[2]}.000Z`;
  return value;
}

function isGroupArchived(group, nowMs = Date.now()) {
  if (!group) return false;
  if (group.archived_at) return true;
  if ((group.retention_mode || 'auto_archive') === 'auto_archive') {
    const baseMs = Date.parse(normalizeDbTime(group.last_activity_at || group.created_at));
    if (Number.isFinite(baseMs) && nowMs > baseMs + ARCHIVE_INACTIVITY_DAYS * 86400_000) {
      return true;
    }
  }
  return false;
}

function computeExpiresAt(group) {
  if (!group || group.archived_at) return null;
  if ((group.retention_mode || 'auto_archive') !== 'auto_archive') return null;
  const baseMs = Date.parse(normalizeDbTime(group.last_activity_at || group.created_at));
  if (!Number.isFinite(baseMs)) return null;
  return new Date(baseMs + ARCHIVE_INACTIVITY_DAYS * 86400_000).toISOString();
}

function getGroupAdminRole(groupId, username) {
  if (!groupId || !username) return null;
  const row = getOnce('SELECT role FROM group_admins WHERE group_id = ? AND username = ?', groupId, username);
  return row ? row.role : null;
}

function getGroupOwnerUsername(groupId) {
  if (!groupId) return null;
  const row = getOnce(
    "SELECT username FROM group_admins WHERE group_id = ? ORDER BY CASE WHEN role = 'owner' THEN 0 ELSE 1 END, created_at ASC LIMIT 1",
    groupId
  );
  return row ? row.username : null;
}

function canManageGroup(user, group) {
  if (!user || !group) return false;
  if (isMaster(user)) return true;
  if (!isAdminCapable(user)) return false;
  return Boolean(getGroupAdminRole(group.id, user.username));
}

function canDeleteGroup(user, group) {
  if (!user || !group) return false;
  if (isMaster(user)) return true;
  if (!isAdminCapable(user)) return false;
  return getGroupAdminRole(group.id, user.username) === 'owner';
}

function requireGroupManager(req, res, next) {
  if (req.isAdmin && req.user && canManageGroup(req.user, req.group)) return next();
  return res.status(403).json({ error: 'Group admin access required' });
}

function requireGroupOwnerOrMaster(req, res, next) {
  if (req.user && canDeleteGroup(req.user, req.group)) return next();
  return res.status(403).json({ error: 'Only the group owner or master admin can delete this group' });
}

async function requireActorOrAdmin(req, group) {
  if (req.isAdmin) return { ok: true, isAdmin: true };
  const { error } = requireActorMember(req, group);
  if (error) return { ok: false, isAdmin: false, error: 'Group member or admin access required' };
  return { ok: true, isAdmin: false };
}

function sanitizeGroup(group, { isAdmin = false, canDelete = false, ownerUsername = undefined } = {}) {
  const { admin_token, passcode, ...rest } = group;
  const inviteEnabled = Boolean(group.invite_enabled);
  const out = {
    ...rest,
    invite_token: (isAdmin || inviteEnabled) ? (group.invite_token ?? null) : null,
    invite_enabled: inviteEnabled,
    roster_locked: Boolean(group.roster_locked),
    retention_mode: group.retention_mode || 'auto_archive',
    default_lang: group.default_lang || 'zh',
    base_currency: group.base_currency || DEFAULT_CURRENCY,
    currency_mode: group.currency_mode === 'variable' ? 'variable' : 'fixed',
    expenses_updated_at: normalizeDbTime(group.expenses_updated_at ?? null),
    last_activity_at: normalizeDbTime(group.last_activity_at || group.created_at),
    archived_at: normalizeDbTime(group.archived_at ?? null),
    is_archived: isGroupArchived(group),
    expires_at: computeExpiresAt(group),
    can_manage: Boolean(isAdmin),
    can_delete: Boolean(canDelete),
  };
  if (ownerUsername !== undefined) {
    out.owner_username = ownerUsername;
  }
  return out;
}

async function requireGroupAccess(req, res, next) {
  const sessionUser = await getSessionUser(req);
  if (isMaster(sessionUser)) {
    const group = getGroupByCode(req.params.code);
    if (!group) return res.status(404).json({ error: 'Group not found' });
    req.user = sessionUser;
    req.isAdmin = true;
    req.canDelete = true;
    req.group = group;
    req.groupArchived = isGroupArchived(group);
    return next();
  }

  const group = getGroupByCode(req.params.code);
  if (sessionUser && isAdminCapable(sessionUser) && group) {
    const adminRole = getGroupAdminRole(group.id, sessionUser.username);
    if (adminRole) {
      req.user = sessionUser;
      req.isAdmin = true;
      req.canDelete = adminRole === 'owner';
      req.group = group;
      req.groupArchived = isGroupArchived(group);
      return next();
    }
  }

  const clientIp = getClientIp(req);
  if (missingGroupLimiter.isLimited(clientIp)) {
    return res.status(429).json({ error: 'Too many invalid group lookups. Please try again later.' });
  }
  const cookies = parseCookies(req.headers.cookie);
  const accessMap = await verifyGroupAccessCookie(cookies[ACCESS_COOKIE_NAME]);
  if (!accessMap || !group || accessMap[group.id] !== (group.access_version || 1)) {
    missingGroupLimiter.hit(clientIp);
    return res.status(401).json({ error: 'Group access required', code: 'GROUP_ACCESS_REQUIRED' });
  }
  if (isGroupArchived(group)) {
    return res.status(410).json({ error: 'This group has been archived', code: 'GROUP_ARCHIVED' });
  }
  if (sessionUser) req.user = sessionUser;
  req.isAdmin = false;
  req.canDelete = false;
  req.group = group;
  req.groupArchived = false;
  return next();
}

function isInsideUploadDir(filePath) {
  const resolved = path.resolve(filePath || '');
  return resolved.startsWith(UPLOAD_DIR + path.sep);
}

function deleteAttachmentsForExpense(expenseId, unlinkList = null) {
  const atts = allOnce('SELECT id, path FROM attachments WHERE expense_id = ?', expenseId);
  const paths = [];
  for (const a of atts) {
    if (a.path && isInsideUploadDir(a.path)) {
      paths.push(a.path);
    }
  }
  runOnce('DELETE FROM attachments WHERE expense_id = ?', expenseId);
  if (Array.isArray(unlinkList)) {
    unlinkList.push(...paths);
  } else {
    unlinkFilesBestEffort(paths);
  }
}

function deleteAttachmentsForSettlement(settlementId, unlinkList = null) {
  const atts = allOnce('SELECT id, path FROM settlement_attachments WHERE settlement_id = ?', settlementId);
  const paths = [];
  for (const a of atts) {
    if (a.path && isInsideUploadDir(a.path)) {
      paths.push(a.path);
    }
  }
  runOnce('DELETE FROM settlement_attachments WHERE settlement_id = ?', settlementId);
  if (Array.isArray(unlinkList)) {
    unlinkList.push(...paths);
  } else {
    unlinkFilesBestEffort(paths);
  }
}

// ---- Actor & Audit ----

// Resolve X-Member-Id → req.actor
function resolveActor(req, res, next) {
  const memberId = req.headers['x-member-id'];
  if (!memberId) { req.actor = null; return next(); }
  // Delayed lookup: we need group context. Do it in route handler.
  req.actorId = memberId;
  next();
}

function getGroupByCode(code) {
  return getOnce('SELECT * FROM groups WHERE code = ?', code);
}

function auditLog(req, action, entityType, entityId = null, changes = null) {
  const grp = req.group || (req.params?.code ? getGroupByCode(req.params.code) : null);
  let actorName = null;
  if (req.actorId && grp) {
    try {
      const m = getOnce('SELECT name FROM members WHERE id = ? AND group_id = ?', req.actorId, grp.id);
      if (m) actorName = m.name;
    } catch {}
  }
  const entry = {
    group_id: grp ? grp.id : null,
    member_id: req.actorId || null,
    member_name: actorName,
    action,
    entity_type: entityType,
    entity_id: entityId || null,
    changes: changes ? JSON.stringify(changes) : null,
  };
  try {
    runOnce('INSERT INTO audit_log (group_id, member_id, member_name, action, entity_type, entity_id, changes) VALUES (?, ?, ?, ?, ?, ?, ?)',
      entry.group_id, entry.member_id, entry.member_name, entry.action, entry.entity_type, entry.entity_id, entry.changes);
  } catch (e) {
    console.error('audit_log insert failed:', e.message);
  }
  if (grp && !LIFECYCLE_AUDIT_ACTIONS.has(action) && !(action === 'delete' && entityType === 'group')) {
    try {
      if (!isGroupArchived(grp)) {
        runOnce('UPDATE groups SET last_activity_at = ? WHERE id = ?', new Date().toISOString(), grp.id);
      }
    } catch (e) {
      console.error('touchGroupActivity failed:', e.message);
    }
  }
}

const app = express();
app.disable('x-powered-by');
const allowedCorsOrigins = process.env.CORS_ORIGIN
  ? process.env.CORS_ORIGIN.split(',').map(s => s.trim()).filter(Boolean)
  : [];
app.use(cors({
  origin: allowedCorsOrigins.length > 0 ? allowedCorsOrigins : false,
  credentials: true,
}));
app.use(express.json({ limit: '256kb' }));
app.use(resolveActor);

// Disable caching and set baseline security headers for all API responses
app.use((req, res, next) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  next();
});

// Helper: generate 6-char alphanumeric code using CSPRNG
function generateCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 6; i++) {
    code += chars[crypto.randomInt(chars.length)];
  }
  return code;
}

function generateUniqueCode() {
  let code;
  let attempts = 0;
  do {
    code = generateCode();
    const existing = getOnce('SELECT id FROM groups WHERE code = ?', code);
    if (!existing) return code;
    attempts++;
  } while (attempts < 100);
  throw new Error('Failed to generate unique code');
}

// nameToColor, nextColorForGroup, calculateSimplifiedDebts are now imported from @splitdumb/core

/**
 * Server wrapper: gather data from DB, then call core's pure calculateSimplifiedDebts.
 * By default includes 'confirmed', 'pending', and 'disputed' settlements so any recorded
 * payment reserves the creditor's balance and prevents double-routing / overpayments until
 * it is explicitly cancelled/deleted.
 * Pass { includePending: false } when confirmed-only balances are required (e.g. member removal).
 */
function calculateSimplifiedDebtsFromDb(groupId, { includePending = true } = {}) {
  const members = allOnce('SELECT id, name FROM members WHERE group_id = ?', groupId);
  const expenses = allOnce('SELECT id, payer_id, amount, payers_data FROM expenses WHERE group_id = ?', groupId);
  const allSplits = allOnce(
    'SELECT s.expense_id, s.member_id, s.share FROM splits s JOIN expenses e ON s.expense_id = e.id WHERE e.group_id = ?',
    groupId
  );
  const settlements = allOnce(
    includePending
      ? "SELECT from_id, to_id, amount FROM settlements WHERE group_id = ? AND status IN ('confirmed', 'pending', 'disputed')"
      : "SELECT from_id, to_id, amount FROM settlements WHERE group_id = ? AND status = 'confirmed'",
    groupId
  );
  return calculateSimplifiedDebts(members, expenses, allSplits, settlements);
}

// Admin middleware is now requireAdmin (from auth.js) — session cookie only, no per-group tokens

// ==================== EXCHANGE RATE LOOKUP ====================
const exchangeRateCache = new Map(); // key: "FROM" -> { rates, fetchedAt, expiresAt }
const EXCHANGE_RATE_TTL_MS = 60 * 60 * 1000;
const EXCHANGE_RATE_MAX_CACHE = 50;

app.get('/api/v1/exchange-rate', asyncRoute(async (req, res) => {
  const sessionUser = await getSessionUser(req);
  if (!sessionUser) {
    const cookies = parseCookies(req.headers.cookie);
    const accessMap = await verifyGroupAccessCookie(cookies[ACCESS_COOKIE_NAME]);
    if (!accessMap || Object.keys(accessMap).length === 0) {
      return res.status(401).json({ error: 'Group access required', code: 'GROUP_ACCESS_REQUIRED' });
    }
  }
  const clientIp = getClientIp(req);
  if (exchangeRateLimiter.isLimited(clientIp)) {
    return res.status(429).json({ error: 'Too many exchange rate requests. Please try again shortly.' });
  }

  const from = normalizeCurrencyCode(req.query.from);
  const to = normalizeCurrencyCode(req.query.to);
  const fromErr = validateCurrency(from);
  if (fromErr) return res.status(400).json({ error: `Invalid "from" currency: ${fromErr}` });
  const toErr = validateCurrency(to);
  if (toErr) return res.status(400).json({ error: `Invalid "to" currency: ${toErr}` });
  if (from === to) {
    return res.json({ from, to, rate: 1, cached: true, fetched_at: new Date().toISOString() });
  }
  const cached = exchangeRateCache.get(from);
  if (cached && cached.expiresAt > Date.now()) {
    const rate = cached.rates?.[to];
    if (typeof rate !== 'number' || !Number.isFinite(rate) || rate <= 0) {
      return res.status(404).json({ error: `Exchange rate not found for ${from} -> ${to}` });
    }
    return res.json({ from, to, rate, cached: true, fetched_at: cached.fetchedAt });
  }
  exchangeRateLimiter.hit(clientIp);
  try {
    const resp = await fetch(`https://open.er-api.com/v6/latest/${from}`, {
      signal: AbortSignal.timeout(5000),
    });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const data = await resp.json();
    if (!data?.rates || typeof data.rates !== 'object') {
      throw new Error('Malformed exchange rate payload');
    }
    const fetchedAt = new Date().toISOString();
    if (exchangeRateCache.size >= EXCHANGE_RATE_MAX_CACHE && !exchangeRateCache.has(from)) {
      const oldestKey = exchangeRateCache.keys().next().value;
      if (oldestKey !== undefined) exchangeRateCache.delete(oldestKey);
    }
    exchangeRateCache.set(from, { rates: data.rates, fetchedAt, expiresAt: Date.now() + EXCHANGE_RATE_TTL_MS });
    const rate = data.rates[to];
    if (typeof rate !== 'number' || !Number.isFinite(rate) || rate <= 0) {
      return res.status(404).json({ error: `Exchange rate not found for ${from} -> ${to}` });
    }
    res.json({ from, to, rate, cached: false, fetched_at: fetchedAt });
  } catch (err) {
    res.status(502).json({ error: 'Could not fetch exchange rate — enter manually' });
  }
}));

// ==================== AUTH ROUTES ====================
// Login/logout handled by auth service — redirect there
app.get('/api/v1/auth/me', requireAuth, (req, res) => {
  res.json({ username: req.user.username, role: req.user.role });
});

// Logout: clear both domain-scoped and host-only session cookies
app.post('/api/v1/auth/logout', (req, res) => {
  const isSecure = Boolean(
    req.secure ||
    req.headers['x-forwarded-proto'] === 'https' ||
    process.env.NODE_ENV === 'production'
  );
  const securePart = isSecure ? '; Secure' : '';
  const domain = process.env.COOKIE_DOMAIN || '.johnzhong.win';
  res.setHeader('Set-Cookie', [
    `johnzhong_session=; Domain=${domain}; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${securePart}`,
    `johnzhong_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${securePart}`,
  ]);
  res.json({ ok: true });
});

// Admin: list groups (Master sees all; group_admin sees only groups they administer)
app.get('/api/v1/admin/groups', requireAdminCapable, (req, res) => {
  try {
    if (isMaster(req.user)) {
      const groups = allOnce(
        `SELECT g.*,
          (SELECT COUNT(*) FROM members WHERE group_id = g.id) as member_count,
          (SELECT COUNT(*) FROM expenses WHERE group_id = g.id) as expense_count,
          (SELECT ga.username FROM group_admins ga WHERE ga.group_id = g.id ORDER BY CASE WHEN ga.role = 'owner' THEN 0 ELSE 1 END, ga.created_at ASC LIMIT 1) as owner_username
        FROM groups g ORDER BY g.created_at DESC`
      ).map(g => sanitizeGroup(g, { isAdmin: true, canDelete: true, ownerUsername: g.owner_username || null }));
      return res.json(groups);
    }

    const groups = allOnce(
      `SELECT g.*,
        ga.role as admin_role,
        (SELECT COUNT(*) FROM members WHERE group_id = g.id) as member_count,
        (SELECT COUNT(*) FROM expenses WHERE group_id = g.id) as expense_count,
        (SELECT ga2.username FROM group_admins ga2 WHERE ga2.group_id = g.id ORDER BY CASE WHEN ga2.role = 'owner' THEN 0 ELSE 1 END, ga2.created_at ASC LIMIT 1) as owner_username
      FROM groups g
      INNER JOIN group_admins ga ON ga.group_id = g.id AND ga.username = ?
      ORDER BY g.created_at DESC`,
      req.user.username
    ).map(g => {
      const { admin_role: adminRole, ...rest } = g;
      return sanitizeGroup(rest, {
        isAdmin: true,
        canDelete: adminRole === 'owner',
        ownerUsername: g.owner_username || req.user.username,
      });
    });
    res.json(groups);
  } catch (err) {
    if (isBusyError(err)) return res.status(503).json({ error: BUSY_ERROR_MSG });
    console.error(err);
    res.status(500).json({ error: 'Failed to list groups' });
  }
});

// ==================== INVITE ROUTES (PUBLIC, RATE-LIMITED) ====================

app.get('/api/v1/invite/:token/status', (req, res) => {
  const clientIp = getClientIp(req);
  if (inviteLimiter.isLimited(clientIp)) {
    return res.status(429).json({ error: 'Too many attempts. Please try again shortly.' });
  }
  inviteLimiter.hit(clientIp);
  const group = getOnce('SELECT * FROM groups WHERE invite_token = ?', req.params.token);
  if (!group || !group.invite_enabled) {
    return res.status(404).json({ valid: false, reason: 'invalid' });
  }
  if (isGroupArchived(group)) {
    return res.status(410).json({ valid: false, reason: 'archived' });
  }
  res.json({ valid: true });
});

app.post('/api/v1/invite/:token/redeem', asyncRoute(async (req, res) => {
  const clientIp = getClientIp(req);
  if (inviteLimiter.isLimited(clientIp)) {
    return res.status(429).json({ error: 'Too many attempts. Please try again shortly.' });
  }
  inviteLimiter.hit(clientIp);
  const group = getOnce('SELECT * FROM groups WHERE invite_token = ?', req.params.token);
  if (!group || !group.invite_enabled) {
    return res.status(404).json({ valid: false, reason: 'invalid' });
  }
  if (isGroupArchived(group)) {
    return res.status(410).json({ valid: false, reason: 'archived' });
  }

  const cookies = parseCookies(req.headers.cookie);
  const existingMap = await verifyGroupAccessCookie(cookies[ACCESS_COOKIE_NAME]);
  const nextMap = mergeGroupAccessMap(existingMap, group.id, group.access_version || 1);
  const jwt = await signGroupAccessCookie(nextMap);
  res.setHeader('Set-Cookie', buildAccessCookieHeader(req, jwt));
  res.json({ code: group.code, name: group.name });
}));

// Batch recent-groups summary lookup for Home page (avoids N full ledger loads).
app.get('/api/v1/groups-summary', asyncRoute(async (req, res) => {
  const raw = typeof req.query.codes === 'string' ? req.query.codes : '';
  const codes = [];
  const seen = new Set();
  for (const part of raw.split(',')) {
    const code = part.trim();
    if (!code || !/^[A-Za-z0-9_-]{1,36}$/.test(code) || seen.has(code)) continue;
    seen.add(code);
    codes.push(code);
    if (codes.length >= 10) break;
  }
  if (codes.length === 0) {
    return res.json({ results: {} });
  }

  const sessionUser = await getSessionUser(req);
  const master = isMaster(sessionUser);
  const clientIp = getClientIp(req);
  if (!master && missingGroupLimiter.isLimited(clientIp)) {
    return res.status(429).json({ error: 'Too many invalid group lookups. Please try again later.' });
  }

  const cookies = parseCookies(req.headers.cookie);
  const accessMap = master ? null : await verifyGroupAccessCookie(cookies[ACCESS_COOKIE_NAME]);

  const placeholders = codes.map(() => '?').join(', ');
  const rows = allOnce(
    `SELECT id, code, name, access_version, archived_at, retention_mode, last_activity_at, created_at FROM groups WHERE code IN (${placeholders})`,
    ...codes
  );
  const byCode = new Map(rows.map(r => [r.code, r]));

  let managedIds = null;
  if (sessionUser && !master && isAdminCapable(sessionUser) && rows.length > 0) {
    const idPlaceholders = rows.map(() => '?').join(', ');
    const adminRows = allOnce(
      `SELECT group_id FROM group_admins WHERE username = ? AND group_id IN (${idPlaceholders})`,
      sessionUser.username,
      ...rows.map(r => r.id)
    );
    managedIds = new Set(adminRows.map(r => r.group_id));
  }

  const results = {};
  let authorizedCount = 0;
  for (const code of codes) {
    const g = byCode.get(code);
    if (master) {
      results[code] = g
        ? { status: 200, name: g.name, is_archived: isGroupArchived(g) }
        : { status: 404 };
      authorizedCount++;
    } else if (g && managedIds?.has(g.id)) {
      results[code] = { status: 200, name: g.name, is_archived: isGroupArchived(g) };
      authorizedCount++;
    } else if (g && accessMap && accessMap[g.id] === (g.access_version || 1)) {
      results[code] = isGroupArchived(g)
        ? { status: 410 }
        : { status: 200, name: g.name };
      authorizedCount++;
    } else {
      // Return identical 401 for both valid unauthorized and nonexistent codes.
      results[code] = { status: 401 };
    }
  }

  if (!master && authorizedCount === 0) {
    missingGroupLimiter.hit(clientIp);
  }
  res.json({ results });
}));

// Gate every /api/v1/groups/:code and /api/v1/groups/:code/* route
app.use('/api/v1/groups/:code', asyncRoute(requireGroupAccess));

// ==================== AUDIT ROUTES ====================

app.get('/api/v1/groups/:code/audit', (req, res) => {
  const group = req.group || getGroupByCode(req.params.code);
  if (!group) return res.status(404).json({ error: 'Group not found' });
  // Clamp limit to 1..200; invalid or missing falls back to 50.
  let limit = parseInt(req.query.limit, 10);
  if (!Number.isFinite(limit)) limit = 50;
  limit = Math.max(1, Math.min(200, limit));
  const log = allOnce(
    'SELECT * FROM audit_log WHERE group_id = ? ORDER BY created_at DESC, id DESC LIMIT ?',
    group.id, limit
  );
  const parsed = log.map(entry => {
    try {
      return { ...entry, changes: entry.changes ? JSON.parse(entry.changes) : null };
    } catch {
      return { ...entry, changes: null };
    }
  });
  res.json(parsed);
});

// ==================== GROUP ROUTES ====================

app.post('/api/v1/groups', requireAdminCapable, (req, res) => {
  const { name, retention_mode: retentionMode, default_lang: defaultLang, base_currency: baseCurrency, currency_mode: currencyMode } = req.body;
  if (!name || typeof name !== 'string' || name.trim().length === 0 || name.trim().length > 50) {
    return res.status(400).json({ error: 'Group name must be 1-50 characters' });
  }
  const resolvedRetention = retentionMode === undefined ? 'auto_archive' : retentionMode;
  if (!['auto_archive', 'evergreen'].includes(resolvedRetention)) {
    return res.status(400).json({ error: 'retention_mode must be auto_archive or evergreen' });
  }
  const resolvedLang = defaultLang === undefined ? 'zh' : defaultLang;
  if (!['en', 'zh'].includes(resolvedLang)) {
    return res.status(400).json({ error: 'default_lang must be en or zh' });
  }
  const resolvedCurrency = baseCurrency === undefined ? DEFAULT_CURRENCY : normalizeCurrencyCode(baseCurrency);
  const currencyErr = validateCurrency(resolvedCurrency);
  if (currencyErr) {
    return res.status(400).json({ error: currencyErr });
  }
  const resolvedCurrencyMode = currencyMode === undefined ? 'fixed' : currencyMode;
  if (!['fixed', 'variable'].includes(resolvedCurrencyMode)) {
    return res.status(400).json({ error: 'currency_mode must be fixed or variable' });
  }
  const id = uuidv4();
  const code = generateUniqueCode();
  const inviteToken = crypto.randomBytes(16).toString('base64url');
  const now = new Date().toISOString();
  // Keep generating admin_token for DB backward compat, but don't return it
  const adminToken = generateCode() + generateCode();
  const ownerUsername = req.user.username;
  try {
    const group = transaction(() => {
      runOnce(
        'INSERT INTO groups (id, name, code, admin_token, invite_token, invite_enabled, access_version, roster_locked, retention_mode, default_lang, base_currency, currency_mode, last_activity_at) VALUES (?, ?, ?, ?, ?, 1, 1, 0, ?, ?, ?, ?, ?)',
        id, name.trim(), code, adminToken, inviteToken, resolvedRetention, resolvedLang, resolvedCurrency, resolvedCurrencyMode, now
      );
      runOnce(
        "INSERT INTO group_admins (group_id, username, role, added_by) VALUES (?, ?, 'owner', ?)",
        id, ownerUsername, ownerUsername
      );
      auditLog(req, 'create', 'group', id, { name: name.trim(), code, retention_mode: resolvedRetention, default_lang: resolvedLang, base_currency: resolvedCurrency, currency_mode: resolvedCurrencyMode, owner: ownerUsername });
      return getOnce('SELECT * FROM groups WHERE id = ?', id);
    });
    res.status(201).json(sanitizeGroup(group, { isAdmin: true, canDelete: true, ownerUsername }));
  } catch (err) {
    if (isBusyError(err)) return res.status(503).json({ error: BUSY_ERROR_MSG });
    console.error(err);
    res.status(500).json({ error: 'Failed to create group' });
  }
});

app.get('/api/v1/groups/:code', (req, res) => {
  const group = req.group;
  const safeGroup = sanitizeGroup(group, {
    isAdmin: req.isAdmin,
    canDelete: Boolean(req.canDelete),
    ownerUsername: req.isAdmin ? getGroupOwnerUsername(group.id) : undefined,
  });

  const members = allOnce('SELECT * FROM members WHERE group_id = ?', group.id).map(m => ({
    ...m,
    expenses_done_at: normalizeDbTime(m.expenses_done_at ?? null),
  }));
  const memberNameById = new Map(members.map(m => [m.id, m.name]));

  const expenses = allOnce(
    `SELECT e.*, m.name as payer_name, COALESCE(ac.cnt, 0) as attachment_count
     FROM expenses e
     JOIN members m ON e.payer_id = m.id
     LEFT JOIN (
       SELECT a.expense_id, COUNT(*) as cnt
       FROM attachments a
       JOIN expenses e2 ON a.expense_id = e2.id
       WHERE e2.group_id = ?
       GROUP BY a.expense_id
     ) ac ON ac.expense_id = e.id
     WHERE e.group_id = ?
     ORDER BY e.created_at DESC`,
    group.id, group.id
  );

  const allSplits = allOnce(
    'SELECT s.expense_id, s.member_id, s.share, m.name as member_name FROM splits s JOIN expenses e ON s.expense_id = e.id JOIN members m ON s.member_id = m.id WHERE e.group_id = ?',
    group.id
  );
  const splitsByExpense = new Map();
  for (const s of allSplits) {
    let list = splitsByExpense.get(s.expense_id);
    if (!list) {
      list = [];
      splitsByExpense.set(s.expense_id, list);
    }
    list.push({ member_id: s.member_id, share: s.share, member_name: s.member_name });
  }

  const baseCurrency = group.base_currency || DEFAULT_CURRENCY;
  const expensesWithSplits = expenses.map(exp => {
    const splits = splitsByExpense.get(exp.id) || [];
    let payerDisplay = exp.payer_name;
    let payerIsMulti = false;
    if (exp.payers_data) {
      try {
        const payers = JSON.parse(exp.payers_data);
        if (payers.length > 0) {
          payerIsMulti = true;
          payerDisplay = payers.map(p => {
            const name = memberNameById.get(p.member_id);
            return name ? `${name} (${formatMoney(p.amount, baseCurrency)})` : '?';
          }).join(' + ');
        }
      } catch {}
    }
    return { ...exp, splits, payer_name: payerDisplay, payer_is_multi: payerIsMulti };
  });

  const settlementRows = allOnce(
    'SELECT s.*, m1.name as from_name, m2.name as to_name FROM settlements s JOIN members m1 ON s.from_id = m1.id JOIN members m2 ON s.to_id = m2.id WHERE s.group_id = ? ORDER BY s.created_at DESC',
    group.id
  );
  const allSettleAtts = allOnce(
    'SELECT sa.id, sa.settlement_id, sa.filename, sa.mimetype, sa.size, sa.created_at FROM settlement_attachments sa JOIN settlements s ON sa.settlement_id = s.id WHERE s.group_id = ? ORDER BY sa.created_at ASC',
    group.id
  );
  const settleAttsById = new Map();
  for (const a of allSettleAtts) {
    let list = settleAttsById.get(a.settlement_id);
    if (!list) {
      list = [];
      settleAttsById.set(a.settlement_id, list);
    }
    list.push({ id: a.id, filename: a.filename, mimetype: a.mimetype, size: a.size, created_at: a.created_at });
  }
  const settlements = settlementRows.map(s => ({
    ...s,
    created_at: normalizeDbTime(s.created_at ?? null),
    attachments: settleAttsById.get(s.id) || [],
  }));

  // Notes via LEFT JOIN so notes whose author is gone still appear; author
  // name falls back live member > notes.author_name snapshot > 'Former member'.
  const notes = allOnce(
    'SELECT n.*, m.name as live_name FROM notes n LEFT JOIN members m ON n.author_member_id = m.id WHERE n.group_id = ? ORDER BY n.pinned DESC, n.created_at DESC',
    group.id
  ).map(noteJson);

  const activeSettlements = settlementRows.filter(
    s => s.status === 'confirmed' || s.status === 'pending' || s.status === 'disputed'
  );
  const debtInfo = calculateSimplifiedDebts(members, expenses, allSplits, activeSettlements);
  const subgroups = allOnce('SELECT * FROM subgroups WHERE group_id = ? ORDER BY created_at ASC', group.id).map(subgroupJson);

  res.json({
    ...safeGroup,
    members,
    subgroups,
    expenses: expensesWithSplits,
    settlements,
    notes,
    balances: debtInfo.balances,
    simplifiedDebts: debtInfo.transactions
  });
});

app.delete('/api/v1/groups/:code', requireGroupOwnerOrMaster, (req, res) => {
  const group = req.group;
  if (!group) return res.status(404).json({ error: 'Group not found' });
  const filesToUnlink = [];
  transaction(() => {
    auditLog(req, 'delete', 'group', group.id, { name: group.name, code: group.code });
    // Foreign-key cascades are disabled; remove utility children explicitly.
    runOnce('DELETE FROM list_items WHERE list_id IN (SELECT id FROM lists WHERE group_id = ?)', group.id);
    runOnce('DELETE FROM lists WHERE group_id = ?', group.id);
    runOnce('DELETE FROM travel_plans WHERE group_id = ?', group.id);
    runOnce('DELETE FROM stay WHERE group_id = ?', group.id);
    runOnce('DELETE FROM subgroups WHERE group_id = ?', group.id);
    runOnce('DELETE FROM group_admins WHERE group_id = ?', group.id);
    // Delete cascading: settlement attachments, settlements, splits, expenses, notes, members, then group
    const settlementIds = allOnce('SELECT id FROM settlements WHERE group_id = ?', group.id);
    settlementIds.forEach(s => deleteAttachmentsForSettlement(s.id, filesToUnlink));
    runOnce('DELETE FROM settlements WHERE group_id = ?', group.id);
    runOnce('DELETE FROM notes WHERE group_id = ?', group.id);
    const expIds = allOnce('SELECT id FROM expenses WHERE group_id = ?', group.id);
    expIds.forEach(e => {
      deleteAttachmentsForExpense(e.id, filesToUnlink);
      runOnce('DELETE FROM splits WHERE expense_id = ?', e.id);
    });
    runOnce('DELETE FROM expenses WHERE group_id = ?', group.id);
    runOnce('DELETE FROM members WHERE group_id = ?', group.id);
    runOnce('DELETE FROM groups WHERE id = ?', group.id);
  });
  unlinkFilesBestEffort(filesToUnlink);
  res.json({ success: true });
});

app.patch('/api/v1/groups/:code', asyncRoute(async (req, res) => {
  const group = req.group;
  const auth = await requireActorOrAdmin(req, group);
  if (!auth.ok) return res.status(401).json({ error: auth.error });

  const { name } = req.body;
  if (name === undefined) {
    return res.status(400).json({ error: 'No fields to update' });
  }
  if (typeof name !== 'string' || name.trim().length === 0 || name.trim().length > 50) {
    return res.status(400).json({ error: 'Group name must be 1-50 characters' });
  }
  try {
    const updated = transaction(() => {
      runOnce('UPDATE groups SET name = ? WHERE id = ?', name.trim(), group.id);
      auditLog(req, 'update', 'group', group.id, { name: name.trim() });
      return getOnce('SELECT * FROM groups WHERE id = ?', group.id);
    });
    res.json(sanitizeGroup(updated, { isAdmin: req.isAdmin, canDelete: Boolean(req.canDelete) }));
  } catch (err) {
    if (isBusyError(err)) return res.status(503).json({ error: BUSY_ERROR_MSG });
    res.status(500).json({ error: 'Failed to update group' });
  }
}));

// ==================== ADMIN LIFECYCLE & ACCESS ROUTES ====================

app.patch('/api/v1/groups/:code/settings', requireGroupManager, (req, res) => {
  const group = req.group;
  const { retention_mode, invite_enabled, roster_locked, default_lang, base_currency, currency_mode } = req.body || {};
  if (retention_mode === undefined && invite_enabled === undefined && roster_locked === undefined && default_lang === undefined && base_currency === undefined && currency_mode === undefined) {
    return res.status(400).json({ error: 'No settings to update' });
  }
  const sets = [];
  const values = [];
  const changes = {};
  if (retention_mode !== undefined) {
    if (!['auto_archive', 'evergreen'].includes(retention_mode)) {
      return res.status(400).json({ error: 'retention_mode must be auto_archive or evergreen' });
    }
    sets.push('retention_mode = ?');
    values.push(retention_mode);
    changes.retention_mode = retention_mode;
  }
  if (default_lang !== undefined) {
    if (!['en', 'zh'].includes(default_lang)) {
      return res.status(400).json({ error: 'default_lang must be en or zh' });
    }
    sets.push('default_lang = ?');
    values.push(default_lang);
    changes.default_lang = default_lang;
  }
  if (base_currency !== undefined) {
    const normCurrency = normalizeCurrencyCode(base_currency);
    const curErr = validateCurrency(normCurrency);
    if (curErr) {
      return res.status(400).json({ error: curErr });
    }
    const currentBase = group.base_currency || DEFAULT_CURRENCY;
    if (normCurrency !== currentBase) {
      const hasForeignExp = getOnce('SELECT id FROM expenses WHERE group_id = ? AND currency IS NOT NULL LIMIT 1', group.id);
      const hasConvertedSettle = getOnce('SELECT id FROM settlements WHERE group_id = ? AND settled_currency IS NOT NULL LIMIT 1', group.id);
      if (hasForeignExp || hasConvertedSettle) {
        return res.status(400).json({ error: 'Cannot change base currency while foreign-currency expenses or converted settlements exist' });
      }
    }
    sets.push('base_currency = ?');
    values.push(normCurrency);
    changes.base_currency = normCurrency;
  }
  if (currency_mode !== undefined) {
    if (!['fixed', 'variable'].includes(currency_mode)) {
      return res.status(400).json({ error: 'currency_mode must be fixed or variable' });
    }
    sets.push('currency_mode = ?');
    values.push(currency_mode);
    changes.currency_mode = currency_mode;
  }
  if (invite_enabled !== undefined) {
    if (typeof invite_enabled !== 'boolean') {
      return res.status(400).json({ error: 'invite_enabled must be a boolean' });
    }
    sets.push('invite_enabled = ?');
    values.push(invite_enabled ? 1 : 0);
    changes.invite_enabled = invite_enabled;
  }
  if (roster_locked !== undefined) {
    if (typeof roster_locked !== 'boolean') {
      return res.status(400).json({ error: 'roster_locked must be a boolean' });
    }
    sets.push('roster_locked = ?');
    values.push(roster_locked ? 1 : 0);
    changes.roster_locked = roster_locked;
  }
  const updated = transaction(() => {
    runOnce(`UPDATE groups SET ${sets.join(', ')} WHERE id = ?`, ...values, group.id);
    auditLog(req, 'settings', 'group', group.id, changes);
    return getOnce('SELECT * FROM groups WHERE id = ?', group.id);
  });
  res.json(sanitizeGroup(updated, { isAdmin: true, canDelete: Boolean(req.canDelete) }));
});

app.post('/api/v1/groups/:code/archive', requireGroupManager, (req, res) => {
  const group = req.group;
  const now = new Date().toISOString();
  const updated = transaction(() => {
    runOnce('UPDATE groups SET archived_at = ? WHERE id = ?', now, group.id);
    auditLog(req, 'archive', 'group', group.id, {});
    return getOnce('SELECT * FROM groups WHERE id = ?', group.id);
  });
  res.json(sanitizeGroup(updated, { isAdmin: true, canDelete: Boolean(req.canDelete) }));
});

app.post('/api/v1/groups/:code/reopen', requireGroupManager, (req, res) => {
  const group = req.group;
  const now = new Date().toISOString();
  const updated = transaction(() => {
    runOnce('UPDATE groups SET archived_at = NULL, last_activity_at = ? WHERE id = ?', now, group.id);
    auditLog(req, 'reopen', 'group', group.id, {});
    return getOnce('SELECT * FROM groups WHERE id = ?', group.id);
  });
  res.json(sanitizeGroup(updated, { isAdmin: true, canDelete: Boolean(req.canDelete) }));
});

app.post('/api/v1/groups/:code/invite/rotate', requireGroupManager, (req, res) => {
  const group = req.group;
  const nextToken = crypto.randomBytes(16).toString('base64url');
  const updated = transaction(() => {
    runOnce('UPDATE groups SET invite_token = ? WHERE id = ?', nextToken, group.id);
    auditLog(req, 'invite_rotate', 'group', group.id, {});
    return getOnce('SELECT * FROM groups WHERE id = ?', group.id);
  });
  res.json(sanitizeGroup(updated, { isAdmin: true, canDelete: Boolean(req.canDelete) }));
});

app.post('/api/v1/groups/:code/access/revoke', requireGroupManager, (req, res) => {
  const group = req.group;
  const nextToken = crypto.randomBytes(16).toString('base64url');
  const updated = transaction(() => {
    runOnce('UPDATE groups SET access_version = COALESCE(access_version, 1) + 1, invite_token = ? WHERE id = ?', nextToken, group.id);
    auditLog(req, 'access_revoke', 'group', group.id, {});
    return getOnce('SELECT * FROM groups WHERE id = ?', group.id);
  });
  res.json(sanitizeGroup(updated, { isAdmin: true, canDelete: Boolean(req.canDelete) }));
});

// ==================== MEMBER ROUTES ====================

app.post('/api/v1/groups/:code/members', (req, res) => {
  const group = req.group;
  if (group.roster_locked && !req.isAdmin) {
    return res.status(403).json({ error: 'Member list is locked by admin' });
  }
  const { name } = req.body;
  if (!name || name.trim().length === 0 || name.length > 30) {
    return res.status(400).json({ error: 'Member name must be 1-30 characters' });
  }
  const memberCountResult = getOnce('SELECT COUNT(*) as count FROM members WHERE group_id = ?', group.id);
  if ((memberCountResult?.count || 0) >= MAX_GROUP_MEMBERS) {
    return res.status(400).json({ error: `Maximum ${MAX_GROUP_MEMBERS} members per group` });
  }
  const existing = getOnce('SELECT id FROM members WHERE group_id = ? AND LOWER(name) = LOWER(?)', group.id, name.trim());
  if (existing) {
    return res.status(409).json({ error: 'That name is already in this group' });
  }
  const id = uuidv4();
  const color = nextColorForGroup(memberCountResult?.count || 0);
  try {
    const member = transaction(() => {
      runOnce('INSERT INTO members (id, group_id, name, color) VALUES (?, ?, ?, ?)', id, group.id, name.trim(), color);
      auditLog(req, 'create', 'member', id, { name: name.trim(), group_code: group.code });
      return getOnce('SELECT * FROM members WHERE id = ?', id);
    });
    res.status(201).json(member);
  } catch (err) {
    if (isBusyError(err)) return res.status(503).json({ error: BUSY_ERROR_MSG });
    res.status(500).json({ error: 'Failed to add member' });
  }
});

function requireMemberImportBeforeUpload(req, res, next) {
  if (req.group.roster_locked && !req.isAdmin) {
    return res.status(403).json({ error: 'Member list is locked by admin' });
  }
  const clientIp = getClientIp(req);
  if (uploadLimiter.isLimited(clientIp)) {
    return res.status(429).json({ error: 'Too many uploads. Please try again later.' });
  }
  uploadLimiter.hit(clientIp);
  next();
}

app.post(
  '/api/v1/groups/:code/members/extract-image',
  requireMemberImportBeforeUpload,
  memberImageUpload.single('screenshot'),
  asyncRoute(async (req, res) => {
    if (!req.file) {
      return res.status(400).json({ error: 'No screenshot uploaded' });
    }
    try {
      const mode = String(req.body?.mode || 'auto').trim().toLowerCase();
      if (!ALLOWED_OCR_MODES.has(mode)) {
        return res.status(400).json({ error: 'Invalid OCR mode' });
      }
      if (!matchesUploadMagicBytes(req.file.path, req.file.mimetype)) {
        return res.status(400).json({ error: 'Uploaded file content does not match its declared file type' });
      }
      const result = await extractMembersFromImage(req.file.path, { mode });
      return res.json({
        members: result.members,
        expected_count: result.expected_count,
        detected_layout: result.detected_layout,
        warnings: result.warnings,
        elapsed_ms: result.elapsed_ms,
      });
    } catch (err) {
      if (err?.code === 'OCR_INVALID_MODE') {
        return res.status(400).json({ error: err.message || 'Invalid OCR mode' });
      }
      if (err?.code === 'OCR_BUSY') {
        return res.status(503).json({ error: err.message || 'OCR is busy, please try again shortly' });
      }
      if (err?.code === 'OCR_UNAVAILABLE') {
        return res.status(503).json({ error: err.message || 'Local OCR runtime is unavailable' });
      }
      if (err?.code === 'OCR_TIMEOUT') {
        return res.status(504).json({ error: err.message || 'Screenshot extraction timed out' });
      }
      if (err?.code === 'OCR_INVALID_IMAGE') {
        return res.status(400).json({ error: err.message || 'Invalid image file' });
      }
      console.error('Member OCR extraction failed:', err);
      return res.status(500).json({ error: 'Failed to extract members from screenshot' });
    } finally {
      unlinkFilesBestEffort([req.file.path]);
    }
  })
);

app.post('/api/v1/groups/:code/members/batch', (req, res) => {
  const group = req.group;
  if (group.roster_locked && !req.isAdmin) {
    return res.status(403).json({ error: 'Member list is locked by admin' });
  }
  const rawNames = req.body?.names;
  if (!Array.isArray(rawNames) || rawNames.length === 0 || rawNames.length > MAX_GROUP_MEMBERS) {
    return res.status(400).json({ error: `Provide between 1 and ${MAX_GROUP_MEMBERS} member names` });
  }
  const trimmedNames = [];
  for (const raw of rawNames) {
    if (typeof raw !== 'string') {
      return res.status(400).json({ error: 'Member names must be 1-30 characters' });
    }
    const name = raw.trim();
    if (name.length === 0 || name.length > 30) {
      return res.status(400).json({ error: 'Member names must be 1-30 characters' });
    }
    trimmedNames.push(name);
  }

  const existingMembers = allOnce('SELECT id, name FROM members WHERE group_id = ?', group.id);
  const existingKeys = new Set(existingMembers.map((m) => String(m.name || '').trim().toLowerCase()));
  const seenInBatch = new Set();
  const toInsert = [];
  const skipped = [];

  for (const name of trimmedNames) {
    const key = name.toLowerCase();
    if (existingKeys.has(key)) {
      skipped.push({ name, reason: 'already_exists' });
    } else if (seenInBatch.has(key)) {
      skipped.push({ name, reason: 'duplicate_in_batch' });
    } else {
      seenInBatch.add(key);
      toInsert.push(name);
    }
  }

  if (existingMembers.length + toInsert.length > MAX_GROUP_MEMBERS) {
    const remaining = Math.max(0, MAX_GROUP_MEMBERS - existingMembers.length);
    return res.status(400).json({
      error: `Maximum ${MAX_GROUP_MEMBERS} members per group (${remaining} slots remaining)`,
    });
  }

  if (toInsert.length === 0) {
    return res.json({ added: [], skipped });
  }

  try {
    const added = transaction(() => {
      const created = [];
      for (let i = 0; i < toInsert.length; i++) {
        const id = uuidv4();
        const name = toInsert[i];
        const color = nextColorForGroup(existingMembers.length + i);
        runOnce('INSERT INTO members (id, group_id, name, color) VALUES (?, ?, ?, ?)', id, group.id, name, color);
        auditLog(req, 'create', 'member', id, { name, group_code: group.code, source: 'import' });
        created.push(getOnce('SELECT * FROM members WHERE id = ?', id));
      }
      return created;
    });
    return res.status(201).json({ added, skipped });
  } catch (err) {
    if (isBusyError(err)) return res.status(503).json({ error: BUSY_ERROR_MSG });
    console.error('Batch member add failed:', err);
    return res.status(500).json({ error: 'Failed to add members' });
  }
});

// Edit member profile (name, venmo, zelle)
app.patch('/api/v1/groups/:code/members/:id', asyncRoute(async (req, res) => {
  const group = req.group || getGroupByCode(req.params.code);
  if (!group) return res.status(404).json({ error: 'Group not found' });
  const auth = await requireActorOrAdmin(req, group);
  if (!auth.ok) return res.status(401).json({ error: auth.error });
  const member = getOnce('SELECT * FROM members WHERE id = ? AND group_id = ?', req.params.id, group.id);
  if (!member) return res.status(404).json({ error: 'Member not found' });

  const { name, venmo_link, zelle_handle } = req.body;
  const updates = [];
  const values = [];
  const changes = {};

  if (name !== undefined) {
    if (!name || name.trim().length === 0 || name.trim().length > 30) {
      return res.status(400).json({ error: 'Member name must be 1-30 characters' });
    }
    const existing = getOnce('SELECT id FROM members WHERE group_id = ? AND LOWER(name) = LOWER(?) AND id != ?', group.id, name.trim(), req.params.id);
    if (existing) {
      return res.status(409).json({ error: 'That name is already in this group' });
    }
    updates.push('name = ?');
    values.push(name.trim());
    changes.name = { from: member.name, to: name.trim() };
  }

  if (venmo_link !== undefined) {
    // Accept: venmo.com/username, @username, full URL, venmo.com/code?user_id=..., or empty to clear
    let normalized = venmo_link ? venmo_link.trim() : null;
    if (normalized) {
      // Strip https?:// prefix for consistent storage
      normalized = normalized.replace(/^https?:\/\/(www\.)?/, '');
      // Strip @ prefix and treat as username
      if (normalized.startsWith('@')) {
        normalized = 'venmo.com/' + normalized.slice(1);
      } else if (!normalized.startsWith('venmo.com') && !normalized.startsWith('http')) {
        // Plain username — wrap in venmo.com/
        normalized = 'venmo.com/' + normalized;
      }
      // Validation: accept venmo.com/username OR venmo.com/code?user_id=...
      const isUsername = /^venmo\.com\/[A-Za-z0-9_.-]+$/.test(normalized);
      const isCodeLink = /^venmo\.com\/code\?user_id=\d+/.test(normalized);
      if (!isUsername && !isCodeLink) {
        return res.status(400).json({ error: 'Venmo link must be venmo.com/username, @username, or a venmo.com/code?user_id=... link' });
      }
    }
    updates.push('venmo_link = ?');
    values.push(normalized);
    changes.venmo_link = normalized ? '***' : null;
  }

  if (zelle_handle !== undefined) {
    const normalized = zelle_handle ? zelle_handle.trim() : null;
    if (normalized && normalized.length > 100) {
      return res.status(400).json({ error: 'Zelle handle too long' });
    }
    updates.push('zelle_handle = ?');
    values.push(normalized);
    changes.zelle_handle = normalized ? '***' : null;
  }

  if (updates.length === 0) {
    return res.status(400).json({ error: 'No fields to update' });
  }

  try {
    const updated = transaction(() => {
      runOnce(`UPDATE members SET ${updates.join(', ')} WHERE id = ?`, ...values, req.params.id);
      auditLog(req, 'update', 'member', req.params.id, changes);
      const row = getOnce('SELECT * FROM members WHERE id = ?', req.params.id);
      return { ...row, expenses_done_at: normalizeDbTime(row.expenses_done_at ?? null) };
    });
    res.json(updated);
  } catch (err) {
    if (isBusyError(err)) return res.status(503).json({ error: BUSY_ERROR_MSG });
    console.error(err);
    res.status(500).json({ error: 'Failed to update member' });
  }
}));

// Toggle per-member "done adding expenses" readiness flag (high-trust: any in-group member or admin)
app.patch('/api/v1/groups/:code/members/:id/expenses-done', asyncRoute(async (req, res) => {
  const group = req.group || getGroupByCode(req.params.code);
  if (!group) return res.status(404).json({ error: 'Group not found' });
  const auth = await requireActorOrAdmin(req, group);
  if (!auth.ok) return res.status(401).json({ error: auth.error });
  const member = getOnce('SELECT * FROM members WHERE id = ? AND group_id = ?', req.params.id, group.id);
  if (!member) return res.status(404).json({ error: 'Member not found' });

  const { done } = req.body || {};
  if (typeof done !== 'boolean') {
    return res.status(400).json({ error: 'done must be a boolean' });
  }

  try {
    const updated = transaction(() => {
      if (!done && !member.expenses_done_at) {
        return { ...member, expenses_done_at: null };
      }
      const nextVal = done ? new Date().toISOString() : null;
      runOnce('UPDATE members SET expenses_done_at = ? WHERE id = ? AND group_id = ?', nextVal, member.id, group.id);
      auditLog(req, done ? 'expenses_done' : 'expenses_undone', 'member', member.id, { name: member.name, done });
      const row = getOnce('SELECT * FROM members WHERE id = ?', member.id);
      return { ...row, expenses_done_at: normalizeDbTime(row.expenses_done_at ?? null) };
    });
    res.json(updated);
  } catch (err) {
    if (isBusyError(err)) return res.status(503).json({ error: BUSY_ERROR_MSG });
    console.error(err);
    res.status(500).json({ error: 'Failed to update member readiness' });
  }
}));

app.delete('/api/v1/groups/:code/members/:id', asyncRoute(async (req, res) => {
  const group = req.group;
  if (group.roster_locked && !req.isAdmin) {
    return res.status(403).json({ error: 'Member list is locked by admin' });
  }

  // High-trust group management: allow either an admin session OR a current in-group member
  if (!req.isAdmin) {
    const { error: actorError } = requireActorMember(req, group);
    if (actorError) return res.status(401).json({ error: 'Group member or admin access required' });
  }

  const member = getOnce('SELECT * FROM members WHERE id = ? AND group_id = ?', req.params.id, group.id);
  if (!member) return res.status(404).json({ error: 'Member not found' });

  const force = req.query.force === 'true';
  const debts = calculateSimplifiedDebtsFromDb(group.id, { includePending: false });
  const balance = debts.balances[member.id]?.balance || 0;

  if (!force && Math.abs(balance) > 0.01) {
    return res.status(400).json({
      error: `Cannot remove ${member.name} — outstanding balance of ${formatMoney(balance, group.base_currency || DEFAULT_CURRENCY)}. Use ?force=true to override.`,
      balance
    });
  }

  try {
    const now = new Date().toISOString();
    const filesToUnlink = [];
    transaction(() => {
      // Snapshot the departing member's name onto their notes, then detach
      // authorship so the notes survive the removal (author_member_id is
      // nullable since the notes migration).
      runOnce(
        'UPDATE notes SET author_name = ?, author_member_id = NULL, revision = revision + 1, updated_at = ? WHERE author_member_id = ? AND group_id = ?',
        member.name, now, req.params.id, group.id
      );
      // Remove member's splits
      const removedSplits = runOnce('DELETE FROM splits WHERE member_id = ?', req.params.id);
      // Remove expenses where this member was the payer
      const solePayerExpenses = allOnce('SELECT id FROM expenses WHERE payer_id = ? AND group_id = ?', req.params.id, group.id);
      solePayerExpenses.forEach(e => {
        deleteAttachmentsForExpense(e.id, filesToUnlink);
        runOnce('DELETE FROM splits WHERE expense_id = ?', e.id);
        runOnce('DELETE FROM expenses WHERE id = ?', e.id);
      });
      if (removedSplits.changes > 0 || solePayerExpenses.length > 0) {
        runOnce('UPDATE groups SET expenses_updated_at = ? WHERE id = ?', now, group.id);
      }
      // Remove settlements involving this member (and their evidence attachments)
      const memberSettlements = allOnce(
        'SELECT id FROM settlements WHERE (from_id = ? OR to_id = ?) AND group_id = ?',
        req.params.id, req.params.id, group.id
      );
      memberSettlements.forEach(s => deleteAttachmentsForSettlement(s.id, filesToUnlink));
      runOnce("DELETE FROM settlements WHERE (from_id = ? OR to_id = ?) AND group_id = ?",
        req.params.id, req.params.id, group.id);
      // Detachment is an edit: invalidate retained drafts of surviving resources.
      runOnce('DELETE FROM travel_plans WHERE member_id = ?', req.params.id);
      runOnce('UPDATE travel_plans SET pickup_by = NULL, revision = revision + 1, updated_at = ? WHERE pickup_by = ? AND group_id = ?',
        now, req.params.id, group.id);
      runOnce('UPDATE list_items SET assignee_id = NULL, revision = revision + 1, updated_at = ? WHERE assignee_id = ? AND list_id IN (SELECT id FROM lists WHERE group_id = ?)',
        now, req.params.id, group.id);
      // Prune departing member from subgroups (delete subgroup if no members remain)
      const groupSubgroups = allOnce('SELECT * FROM subgroups WHERE group_id = ?', group.id);
      for (const row of groupSubgroups) {
        const sg = subgroupJson(row);
        const nextMembers = sg.member_ids.filter(id => id !== req.params.id);
        const nextHeads = sg.head_ids.filter(id => id !== req.params.id);
        if (nextMembers.length === 0) {
          runOnce('DELETE FROM subgroups WHERE id = ?', sg.id);
        } else if (nextMembers.length !== sg.member_ids.length || nextHeads.length !== sg.head_ids.length) {
          runOnce('UPDATE subgroups SET member_ids = ?, head_ids = ? WHERE id = ?',
            JSON.stringify(nextMembers), JSON.stringify(nextHeads), sg.id);
        }
      }
      // Remove the member
      runOnce('DELETE FROM members WHERE id = ? AND group_id = ?', req.params.id, group.id);
      auditLog(req, 'delete', 'member', req.params.id, { name: member.name, balance: Math.round(balance * 100) / 100, force });
    });
    unlinkFilesBestEffort(filesToUnlink);
    res.json({ success: true });
  } catch (err) {
    if (isBusyError(err)) return res.status(503).json({ error: BUSY_ERROR_MSG });
    console.error(err);
    res.status(500).json({ error: 'Failed to remove member' });
  }
}));

// ==================== SUBGROUP PROFILE ROUTES ====================

function subgroupJson(row) {
  let memberIds = [];
  let headIds = [];
  try { memberIds = JSON.parse(row.member_ids || '[]'); } catch {}
  try { headIds = JSON.parse(row.head_ids || '[]'); } catch {}
  return {
    id: row.id,
    group_id: row.group_id,
    label: row.label,
    member_ids: Array.isArray(memberIds) ? memberIds : [],
    head_ids: Array.isArray(headIds) ? headIds : [],
    created_at: row.created_at,
  };
}

function resolveHeadSubgroups(groupId, headSubgroupIds) {
  if (!Array.isArray(headSubgroupIds) || headSubgroupIds.length === 0) return [];
  const all = allOnce('SELECT * FROM subgroups WHERE group_id = ?', groupId).map(subgroupJson);
  const byId = new Map(all.map(sg => [sg.id, sg]));
  const result = [];
  const seen = new Set();
  for (const id of headSubgroupIds) {
    if (seen.has(id)) continue;
    const sg = byId.get(id);
    if (sg && sg.head_ids.length > 0) {
      seen.add(id);
      result.push(sg);
    }
  }
  return result;
}

app.get('/api/v1/groups/:code/subgroups', (req, res) => {
  const group = req.group || getGroupByCode(req.params.code);
  if (!group) return res.status(404).json({ error: 'Group not found' });
  const rows = allOnce('SELECT * FROM subgroups WHERE group_id = ? ORDER BY created_at ASC', group.id);
  res.json(rows.map(subgroupJson));
});

app.post('/api/v1/groups/:code/subgroups', (req, res) => {
  const group = req.group || getGroupByCode(req.params.code);
  if (!group) return res.status(404).json({ error: 'Group not found' });
  const { error: actorError } = requireActorMember(req, group);
  if (actorError) return res.status(400).json({ error: actorError });

  const validationError = validateSubgroup(req.body);
  if (validationError) return res.status(400).json({ error: validationError });

  const memberIds = [...new Set(req.body.member_ids)];
  const headIds = [...new Set(Array.isArray(req.body.head_ids) ? req.body.head_ids : [])];
  const validMembers = new Set(allOnce('SELECT id FROM members WHERE group_id = ?', group.id).map(m => m.id));
  for (const mid of memberIds) {
    if (!validMembers.has(mid)) return res.status(400).json({ error: `Member ${mid} is not in this group` });
  }
  for (const hid of headIds) {
    if (!validMembers.has(hid)) return res.status(400).json({ error: `Head member ${hid} is not in this group` });
  }

  const id = uuidv4();
  const label = req.body.label.trim();
  const created = transaction(() => {
    runOnce(
      'INSERT INTO subgroups (id, group_id, label, member_ids, head_ids) VALUES (?, ?, ?, ?, ?)',
      id, group.id, label, JSON.stringify(memberIds), JSON.stringify(headIds)
    );
    auditLog(req, 'create', 'subgroup', id, { label, member_ids: memberIds, head_ids: headIds });
    return subgroupJson(getOnce('SELECT * FROM subgroups WHERE id = ?', id));
  });
  res.status(201).json(created);
});

app.patch('/api/v1/groups/:code/subgroups/:id', (req, res) => {
  const group = req.group || getGroupByCode(req.params.code);
  if (!group) return res.status(404).json({ error: 'Group not found' });
  const { error: actorError } = requireActorMember(req, group);
  if (actorError) return res.status(400).json({ error: actorError });

  const existing = getOnce('SELECT * FROM subgroups WHERE id = ? AND group_id = ?', req.params.id, group.id);
  if (!existing) return res.status(404).json({ error: 'Subgroup not found' });

  const validationError = validateSubgroup(req.body);
  if (validationError) return res.status(400).json({ error: validationError });

  const memberIds = [...new Set(req.body.member_ids)];
  const headIds = [...new Set(Array.isArray(req.body.head_ids) ? req.body.head_ids : [])];
  const validMembers = new Set(allOnce('SELECT id FROM members WHERE group_id = ?', group.id).map(m => m.id));
  for (const mid of memberIds) {
    if (!validMembers.has(mid)) return res.status(400).json({ error: `Member ${mid} is not in this group` });
  }
  for (const hid of headIds) {
    if (!validMembers.has(hid)) return res.status(400).json({ error: `Head member ${hid} is not in this group` });
  }

  const label = req.body.label.trim();
  const updated = transaction(() => {
    runOnce(
      'UPDATE subgroups SET label = ?, member_ids = ?, head_ids = ? WHERE id = ? AND group_id = ?',
      label, JSON.stringify(memberIds), JSON.stringify(headIds), existing.id, group.id
    );
    auditLog(req, 'update', 'subgroup', existing.id, { label, member_ids: memberIds, head_ids: headIds });
    return subgroupJson(getOnce('SELECT * FROM subgroups WHERE id = ?', existing.id));
  });
  res.json(updated);
});

app.delete('/api/v1/groups/:code/subgroups/:id', (req, res) => {
  const group = req.group || getGroupByCode(req.params.code);
  if (!group) return res.status(404).json({ error: 'Group not found' });
  const { error: actorError } = requireActorMember(req, group);
  if (actorError) return res.status(400).json({ error: actorError });

  const existing = getOnce('SELECT * FROM subgroups WHERE id = ? AND group_id = ?', req.params.id, group.id);
  if (!existing) return res.status(404).json({ error: 'Subgroup not found' });

  transaction(() => {
    runOnce('DELETE FROM subgroups WHERE id = ? AND group_id = ?', existing.id, group.id);
    auditLog(req, 'delete', 'subgroup', existing.id, { label: existing.label });
  });
  res.json({ success: true });
});

// ==================== EXPENSE ROUTES ====================

function resolveExpenseCurrencyAndAmount({ amount, currency, original_amount, exchange_rate }, groupCurrency) {
  const baseCur = groupCurrency || DEFAULT_CURRENCY;
  if (currency !== undefined && currency !== null && String(currency).trim() !== '') {
    const normCur = normalizeCurrencyCode(currency);
    const curErr = validateCurrency(normCur);
    if (curErr) return { error: curErr };
    if (normCur !== baseCur) {
      if (typeof original_amount !== 'number' || !Number.isFinite(original_amount) || original_amount <= 0) {
        return { error: 'Original amount must be greater than 0' };
      }
      const rateErr = validateExchangeRate(exchange_rate);
      if (rateErr) return { error: rateErr };
      const origRounded = Math.round(original_amount * 100) / 100;
      const converted = Math.round(original_amount * exchange_rate * 100) / 100;
      if (converted <= 0) return { error: 'Converted amount must be greater than 0' };
      return {
        amount: converted,
        currency: normCur,
        original_amount: origRounded,
        exchange_rate,
      };
    }
  }
  if (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0) {
    return { error: 'Amount must be greater than 0' };
  }
  return {
    amount: Math.round(amount * 100) / 100,
    currency: null,
    original_amount: null,
    exchange_rate: null,
  };
}

app.post('/api/v1/groups/:code/expenses', asyncRoute(async (req, res) => {
  const group = req.group || getGroupByCode(req.params.code);
  if (!group) return res.status(404).json({ error: 'Group not found' });
  const auth = await requireActorOrAdmin(req, group);
  if (!auth.ok) return res.status(401).json({ error: auth.error });
  const { description, amount, currency, original_amount, exchange_rate, payer_id, split_type, split_among, exact_amounts, percentages, shares: sharesInput, nights: nightsInput, nights_mode, calc_method: calcMethod, num_nights, date, date_range_start, date_range_end, created_by, category, notes, payers, itemized, head_subgroup_ids, clear_actor_done } = req.body;

  if (clear_actor_done !== undefined && typeof clear_actor_done !== 'boolean') {
    return res.status(400).json({ error: 'clear_actor_done must be a boolean' });
  }

  if (typeof description !== 'string' || description.trim().length === 0) return res.status(400).json({ error: 'Description is required' });
  if (description.trim().length > MAX_EXPENSE_DESCRIPTION_LEN) return res.status(400).json({ error: `Description must be at most ${MAX_EXPENSE_DESCRIPTION_LEN} characters` });
  const resolvedMoney = resolveExpenseCurrencyAndAmount(
    { amount, currency, original_amount, exchange_rate },
    group.base_currency || DEFAULT_CURRENCY
  );
  if (resolvedMoney.error) return res.status(400).json({ error: resolvedMoney.error });
  if (resolvedMoney.currency && (group.currency_mode || 'fixed') !== 'variable') {
    return res.status(400).json({ error: 'Foreign currency expenses require variable currency mode' });
  }
  const roundedAmount = resolvedMoney.amount;
  if (!payer_id) return res.status(400).json({ error: 'Payer is required' });

  // Validate category if provided
  if (category && !CATEGORIES.includes(category)) {
    return res.status(400).json({ error: `Invalid category. Must be one of: ${CATEGORIES.join(', ')}` });
  }
  // Truncate notes
  const safeNotes = notes ? notes.substring(0, 500) : null;

  const members = allOnce('SELECT id, name FROM members WHERE group_id = ?', group.id);
  const memberNameById = new Map(members.map(m => [m.id, m.name]));
  const memberIds = new Set(memberNameById.keys());
  if (!memberIds.has(payer_id)) return res.status(400).json({ error: 'Payer must be a member of this group' });

  const type = split_type || 'equal';

  let splitMemberIds;
  if (split_among && split_among.length > 0) {
    const uniqueSplit = [...new Set(split_among)];
    for (const mid of uniqueSplit) {
      if (!memberIds.has(mid)) return res.status(400).json({ error: `Member ${mid} is not in this group` });
    }
    splitMemberIds = uniqueSplit;
  } else {
    splitMemberIds = members.map(m => m.id);
  }
  if (splitMemberIds.length === 0) return res.status(400).json({ error: 'At least one person must be in the split' });

  const { shares: rawShares, error: splitError } = calculateSplits(type, roundedAmount, splitMemberIds, {
    sharesInput,
    nightsInput,
    nightsMode: nights_mode,
    dateRangeStart: date_range_start,
    dateRangeEnd: date_range_end,
    numNights: num_nights,
    calcMethod: calcMethod,
    exactAmounts: exact_amounts,
    percentages,
    itemizedInput: itemized,
  });
  if (splitError) return res.status(400).json({ error: splitError });

  const activeHeadSubgroups = resolveHeadSubgroups(group.id, head_subgroup_ids);
  const shares = activeHeadSubgroups.length > 0
    ? applySubgroupHeads(rawShares, activeHeadSubgroups)
    : rawShares;

  // Anti-fat-finger
  const recent = getOnce(
    "SELECT id FROM expenses WHERE group_id = ? AND payer_id = ? AND description = ? AND amount = ? AND created_at > datetime('now', '-1 minute')",
    group.id, payer_id, description.trim(), roundedAmount
  );
  if (recent) return res.status(409).json({ error: 'Duplicate expense — similar expense was added in the last minute' });

  const id = uuidv4();
  const expenseDate = date || new Date().toISOString().split('T')[0];

  // Build nights_data: store member-day matrix with mode + calc metadata
  let nightsDataJson = null;
  let drStart = null;
  let drEnd = null;
  if (type === 'nights') {
    const nightData = buildNightsData(nightsInput, {
      nightsMode: nights_mode,
      dateRangeStart: date_range_start,
      dateRangeEnd: date_range_end,
      numNights: num_nights,
      calcMethod: calcMethod,
    });
    nightsDataJson = nightData.json;
    drStart = nightData.drStart;
    drEnd = nightData.drEnd;
  }

  if (payers && payers.length > 0) {
    if (!Array.isArray(payers)) return res.status(400).json({ error: 'payers must be an array' });
    let payerSum = 0;
    for (const p of payers) {
      if (!p || !memberIds.has(p.member_id)) return res.status(400).json({ error: 'Each payer must be a group member' });
      const pa = Number(p.amount);
      if (!Number.isFinite(pa) || pa <= 0) return res.status(400).json({ error: 'Each payer must have an amount greater than 0' });
      payerSum += pa;
    }
    if (Math.abs(payerSum - roundedAmount) > 0.01) {
      return res.status(400).json({ error: `Payer amounts must sum to ${formatMoney(roundedAmount, group.base_currency || DEFAULT_CURRENCY)}` });
    }
  }

  try {
    const payersDataJson = payers && payers.length > 0 ? JSON.stringify(payers) : null;

    const sharesDataJson = (type === 'shares' && sharesInput) ? JSON.stringify(sharesInput) : null;
    const itemizedDataJson = (type === 'itemized' && itemized) ? JSON.stringify(itemized) : null;
    const subgroupDataJson = activeHeadSubgroups.length > 0
      ? JSON.stringify({
          head_subgroup_ids: activeHeadSubgroups.map(sg => sg.id),
          subgroups: activeHeadSubgroups.map(sg => ({ id: sg.id, label: sg.label, member_ids: sg.member_ids, head_ids: sg.head_ids })),
          raw_members: splitMemberIds,
        })
      : null;
    const created = transaction(() => {
      const nowIso = new Date().toISOString();
      runOnce(
        'INSERT INTO expenses (id, group_id, description, amount, payer_id, split_type, date, created_by, date_range_start, date_range_end, nights_data, category, notes, payers_data, shares_data, itemized_data, subgroup_data, currency, original_amount, exchange_rate) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        id, group.id, description.trim(), roundedAmount, payer_id, type, expenseDate, created_by || null, drStart, drEnd, nightsDataJson, category || null, safeNotes, payersDataJson, sharesDataJson, itemizedDataJson, subgroupDataJson, resolvedMoney.currency, resolvedMoney.original_amount, resolvedMoney.exchange_rate
      );
      for (const [mid, share] of Object.entries(shares)) {
        runOnce('INSERT INTO splits (expense_id, member_id, share) VALUES (?, ?, ?)', id, mid, share);
      }
      runOnce('UPDATE groups SET expenses_updated_at = ? WHERE id = ?', nowIso, group.id);
      if (clear_actor_done === true && req.actorId && memberIds.has(req.actorId)) {
        const cleared = runOnce(
          'UPDATE members SET expenses_done_at = NULL WHERE id = ? AND group_id = ? AND expenses_done_at IS NOT NULL',
          req.actorId, group.id
        );
        if (cleared.changes > 0) {
          auditLog(req, 'expenses_undone', 'member', req.actorId, {
            name: memberNameById.get(req.actorId) || '',
            done: false,
            reason: 'new_expense',
          });
        }
      }
      const payerName = memberNameById.get(payer_id) || 'unknown';
      auditLog(req, 'create', 'expense', id, {
        description: description.trim(),
        amount: roundedAmount,
        ...(resolvedMoney.currency ? { currency: resolvedMoney.currency, original_amount: resolvedMoney.original_amount, exchange_rate: resolvedMoney.exchange_rate } : {}),
        payer: payerName,
        split_type: type,
        date: expenseDate,
        ...(category ? { category } : {}),
        ...(safeNotes ? { notes: safeNotes } : {}),
        splits: Object.fromEntries(Object.entries(shares).map(([mid, s]) => [memberNameById.get(mid) || mid, s]))
      });
      const expense = getOnce('SELECT * FROM expenses WHERE id = ?', id);
      const splits = allOnce('SELECT s.member_id, s.share, m.name as member_name FROM splits s JOIN members m ON s.member_id = m.id WHERE s.expense_id = ?', id);
      return { ...expense, splits };
    });
    res.status(201).json(created);
  } catch (err) {
    if (isBusyError(err)) return res.status(503).json({ error: BUSY_ERROR_MSG });
    console.error(err);
    res.status(500).json({ error: 'Failed to add expense' });
  }
}));

// Edit expense (in-group member or admin)
app.patch('/api/v1/groups/:code/expenses/:id', asyncRoute(async (req, res) => {
  const group = req.group || getGroupByCode(req.params.code);
  if (!group) return res.status(404).json({ error: 'Group not found' });
  const auth = await requireActorOrAdmin(req, group);
  if (!auth.ok) return res.status(401).json({ error: auth.error });

  const expense = getOnce('SELECT * FROM expenses WHERE id = ? AND group_id = ?', req.params.id, group.id);
  if (!expense) return res.status(404).json({ error: 'Expense not found' });

  const { description, amount, currency, original_amount, exchange_rate, payer_id, split_type, split_among, exact_amounts, percentages, shares: sharesInput, nights: nightsInput, nights_mode, calc_method: calcMethod, num_nights, date, date_range_start, date_range_end, category, notes, payers, itemized, head_subgroup_ids } = req.body;

  // Build update fields
  const updates = [];
  const values = [];

  if (description !== undefined) {
    if (typeof description !== 'string' || description.trim().length === 0) return res.status(400).json({ error: 'Description cannot be empty' });
    if (description.trim().length > MAX_EXPENSE_DESCRIPTION_LEN) return res.status(400).json({ error: `Description must be at most ${MAX_EXPENSE_DESCRIPTION_LEN} characters` });
    updates.push('description = ?');
    values.push(description.trim());
  }

  let newAmount = expense.amount;
  let resolvedCurrencyFields = {
    currency: expense.currency || null,
    original_amount: expense.original_amount ?? null,
    exchange_rate: expense.exchange_rate ?? null,
  };
  const currencyTouched = currency !== undefined || original_amount !== undefined || exchange_rate !== undefined || amount !== undefined;
  if (currencyTouched) {
    const groupCurrency = group.base_currency || DEFAULT_CURRENCY;
    if (expense.currency && expense.currency !== groupCurrency && amount !== undefined && currency === undefined && original_amount === undefined && exchange_rate === undefined) {
      return res.status(400).json({ error: 'Update original_amount/exchange_rate or switch currency back to base currency to change amount' });
    }
    const nextCurrency = currency !== undefined ? (currency ? normalizeCurrencyCode(currency) : null) : expense.currency;
    const nextOrig = original_amount !== undefined ? original_amount : expense.original_amount;
    const nextRate = exchange_rate !== undefined ? exchange_rate : expense.exchange_rate;
    const nextAmtInput = amount !== undefined ? amount : expense.amount;
    const resolvedMoney = resolveExpenseCurrencyAndAmount(
      { amount: nextAmtInput, currency: nextCurrency, original_amount: nextOrig, exchange_rate: nextRate },
      groupCurrency
    );
    if (resolvedMoney.error) return res.status(400).json({ error: resolvedMoney.error });
    if (resolvedMoney.currency && (group.currency_mode || 'fixed') !== 'variable' && resolvedMoney.currency !== expense.currency) {
      return res.status(400).json({ error: 'Foreign currency expenses require variable currency mode' });
    }
    newAmount = resolvedMoney.amount;
    resolvedCurrencyFields = {
      currency: resolvedMoney.currency,
      original_amount: resolvedMoney.original_amount,
      exchange_rate: resolvedMoney.exchange_rate,
    };
    updates.push('amount = ?', 'currency = ?', 'original_amount = ?', 'exchange_rate = ?');
    values.push(resolvedMoney.amount, resolvedMoney.currency, resolvedMoney.original_amount, resolvedMoney.exchange_rate);
  }
  if (payer_id !== undefined) {
    const payer = getOnce('SELECT id FROM members WHERE id = ? AND group_id = ?', payer_id, group.id);
    if (!payer) return res.status(400).json({ error: 'Payer must be a member' });
    updates.push('payer_id = ?');
    values.push(payer_id);
  }
  if (date !== undefined) {
    updates.push('date = ?');
    values.push(date);
  }
  if (category !== undefined) {
    if (category && !CATEGORIES.includes(category)) {
      return res.status(400).json({ error: `Invalid category: ${category}` });
    }
    updates.push('category = ?');
    values.push(category || null);
  }
  if (notes !== undefined) {
    updates.push('notes = ?');
    values.push(notes ? notes.substring(0, 500) : null);
  }

  // Snapshot pre-edit financial state for accurate balanceAffected diffing
  const existingSplitRows = allOnce('SELECT member_id, share FROM splits WHERE expense_id = ?', expense.id);
  const prevSplitsMap = {};
  for (const s of existingSplitRows) prevSplitsMap[s.member_id] = Number(s.share);
  const canonicalPayers = (raw) => {
    if (!raw) return null;
    let arr = raw;
    if (typeof raw === 'string') {
      try { arr = JSON.parse(raw); } catch { return null; }
    }
    if (!Array.isArray(arr) || arr.length === 0) return null;
    const norm = arr
      .filter(p => p && p.member_id)
      .map(p => [String(p.member_id), Math.round((Number(p.amount) || 0) * 100)])
      .sort((a, b) => a[0].localeCompare(b[0]));
    return norm.length > 0 ? JSON.stringify(norm) : null;
  };
  const prevPayersCanonical = canonicalPayers(expense.payers_data);
  const roundedAmount = Math.round(newAmount * 100) / 100;

  // If amount, currency, split_type, split_among, or nights params changed, recalculate splits
  const newType = split_type || expense.split_type;
  const members = allOnce('SELECT id, name FROM members WHERE group_id = ?', group.id);
  const memberNameById = new Map(members.map(m => [m.id, m.name]));
  const memberIds = new Set(memberNameById.keys());

  let needsResplit = split_type || currencyTouched || split_among || sharesInput || exact_amounts || percentages || nightsInput || nights_mode || calcMethod || itemized || date_range_start !== undefined || date_range_end !== undefined || num_nights !== undefined || head_subgroup_ids !== undefined;
  let resolvedSplits = null;
  let nightsDataJson = null;
  let drStart = null;
  let drEnd = null;
  let finalPayersData = expense.payers_data;

  if (needsResplit) {
    let storedSubgroupMeta = null;
    if (expense.subgroup_data) {
      try { storedSubgroupMeta = JSON.parse(expense.subgroup_data); } catch {}
    }
    let effectiveItemized = itemized;
    if (effectiveItemized === undefined && newType === 'itemized' && expense.itemized_data) {
      try { effectiveItemized = JSON.parse(expense.itemized_data); } catch {}
    }
    let effectiveSharesInput = sharesInput;
    if (effectiveSharesInput === undefined && newType === 'shares' && expense.shares_data) {
      try { effectiveSharesInput = JSON.parse(expense.shares_data); } catch {}
    }
    let effectiveNightsInput = nightsInput;
    let effectiveNightsMode = nights_mode;
    let effectiveCalcMethod = calcMethod;
    let effectiveNumNights = num_nights;
    if (newType === 'nights' && expense.nights_data) {
      try {
        const parsedNights = JSON.parse(expense.nights_data);
        if (parsedNights && typeof parsedNights === 'object') {
          if (effectiveNightsInput === undefined) {
            const extracted = {};
            for (const [k, v] of Object.entries(parsedNights)) {
              if (!k.startsWith('_')) extracted[k] = v;
            }
            effectiveNightsInput = extracted;
          }
          if (effectiveNightsMode === undefined && parsedNights._mode) effectiveNightsMode = parsedNights._mode;
          if (effectiveCalcMethod === undefined && parsedNights._calc) effectiveCalcMethod = parsedNights._calc;
          if (effectiveNumNights === undefined && parsedNights._num_nights !== undefined) effectiveNumNights = parsedNights._num_nights;
        }
      } catch {}
    }
    const effectiveDateRangeStart = date_range_start !== undefined ? date_range_start : expense.date_range_start;
    const effectiveDateRangeEnd = date_range_end !== undefined ? date_range_end : expense.date_range_end;
    const effectiveHeadSubgroupIds = head_subgroup_ids !== undefined
      ? head_subgroup_ids
      : (Array.isArray(storedSubgroupMeta?.head_subgroup_ids) ? storedSubgroupMeta.head_subgroup_ids : []);

    let splitMemberIds;
    if (split_among && split_among.length > 0) {
      const uniqueSplit = [...new Set(split_among)];
      for (const mid of uniqueSplit) {
        if (!memberIds.has(mid)) return res.status(400).json({ error: `Member ${mid} not in group` });
      }
      splitMemberIds = uniqueSplit;
    } else if (head_subgroup_ids === undefined && Array.isArray(storedSubgroupMeta?.raw_members) && storedSubgroupMeta.raw_members.length > 0) {
      splitMemberIds = storedSubgroupMeta.raw_members.filter(mid => memberIds.has(mid));
    } else {
      splitMemberIds = existingSplitRows.map(s => s.member_id);
    }
    if (splitMemberIds.length === 0) return res.status(400).json({ error: 'At least one person must be in the split' });

    const { shares: rawSplits, error: splitError } = calculateSplits(newType, roundedAmount, splitMemberIds, {
      sharesInput: effectiveSharesInput,
      nightsInput: effectiveNightsInput,
      nightsMode: effectiveNightsMode,
      dateRangeStart: effectiveDateRangeStart,
      dateRangeEnd: effectiveDateRangeEnd,
      numNights: effectiveNumNights,
      calcMethod: effectiveCalcMethod,
      exactAmounts: exact_amounts,
      percentages,
      itemizedInput: effectiveItemized,
    });
    if (splitError) return res.status(400).json({ error: splitError });
    const activeHeadSubgroups = resolveHeadSubgroups(group.id, effectiveHeadSubgroupIds);
    resolvedSplits = activeHeadSubgroups.length > 0
      ? applySubgroupHeads(rawSplits, activeHeadSubgroups)
      : rawSplits;

    updates.push('split_type = ?');
    values.push(newType);

    // Handle nights-specific columns
    if (newType === 'nights') {
      const nightData = buildNightsData(effectiveNightsInput || {}, {
        nightsMode: effectiveNightsMode,
        dateRangeStart: effectiveDateRangeStart,
        dateRangeEnd: effectiveDateRangeEnd,
        numNights: effectiveNumNights,
        calcMethod: effectiveCalcMethod,
      });
      nightsDataJson = nightData.json;
      drStart = nightData.drStart;
      drEnd = nightData.drEnd;
      updates.push('nights_data = ?');
      values.push(nightsDataJson);
      updates.push('date_range_start = ?');
      values.push(drStart);
      updates.push('date_range_end = ?');
      values.push(drEnd);
    } else {
      updates.push('nights_data = ?');
      values.push(null);
      updates.push('date_range_start = ?');
      values.push(null);
      updates.push('date_range_end = ?');
      values.push(null);
    }

    // Handle shares_data
    if (newType === 'shares' && effectiveSharesInput) {
      updates.push('shares_data = ?');
      values.push(JSON.stringify(effectiveSharesInput));
    } else if (newType !== 'shares') {
      updates.push('shares_data = ?');
      values.push(null);
    }

    // Handle itemized_data
    if (newType === 'itemized' && effectiveItemized) {
      updates.push('itemized_data = ?');
      values.push(JSON.stringify(effectiveItemized));
    } else if (newType !== 'itemized') {
      updates.push('itemized_data = ?');
      values.push(null);
    }

    // Handle subgroup_data
    if (head_subgroup_ids !== undefined) {
      const sgJson = activeHeadSubgroups.length > 0
        ? JSON.stringify({
            head_subgroup_ids: activeHeadSubgroups.map(sg => sg.id),
            subgroups: activeHeadSubgroups.map(sg => ({ id: sg.id, label: sg.label, member_ids: sg.member_ids, head_ids: sg.head_ids })),
            raw_members: splitMemberIds,
          })
        : null;
      updates.push('subgroup_data = ?');
      values.push(sgJson);
    }
  }

  // Handle payers_data even when needsResplit is false (e.g. standalone { payers } or switching back to single-payer)
  if (payers !== undefined) {
    if (payers !== null && !Array.isArray(payers)) {
      return res.status(400).json({ error: 'payers must be an array' });
    }
    if (Array.isArray(payers) && payers.length > 0) {
      let payerSum = 0;
      for (const p of payers) {
        if (!p || !memberIds.has(p.member_id)) return res.status(400).json({ error: 'Each payer must be a group member' });
        const pa = Number(p.amount);
        if (!Number.isFinite(pa) || pa <= 0) return res.status(400).json({ error: 'Each payer must have an amount greater than 0' });
        payerSum += pa;
      }
      if (Math.abs(payerSum - roundedAmount) > 0.01) {
        return res.status(400).json({ error: `Payer amounts must sum to ${formatMoney(roundedAmount, group.base_currency || DEFAULT_CURRENCY)}` });
      }
    }
    finalPayersData = Array.isArray(payers) && payers.length > 0 ? JSON.stringify(payers) : null;
    updates.push('payers_data = ?');
    values.push(finalPayersData);
  } else if (needsResplit && Math.abs(roundedAmount - expense.amount) > 0.005 && expense.payers_data) {
    try {
      const oldPayers = JSON.parse(expense.payers_data);
      if (Array.isArray(oldPayers) && oldPayers.length > 0) {
        const oldSum = oldPayers.reduce((s, p) => s + (Number(p.amount) || 0), 0);
        if (oldSum > 0) {
          const rescaled = oldPayers.map(p => ({
            member_id: p.member_id,
            amount: Math.round(((Number(p.amount) || 0) / oldSum) * roundedAmount * 100) / 100,
          }));
          const newSum = rescaled.reduce((s, p) => s + p.amount, 0);
          const remCents = Math.round((roundedAmount - newSum) * 100);
          if (remCents !== 0) {
            let maxIdx = 0;
            for (let i = 1; i < rescaled.length; i++) {
              if (rescaled[i].amount > rescaled[maxIdx].amount) maxIdx = i;
            }
            rescaled[maxIdx].amount = Math.round((rescaled[maxIdx].amount + remCents / 100) * 100) / 100;
          }
          finalPayersData = JSON.stringify(rescaled);
          updates.push('payers_data = ?');
          values.push(finalPayersData);
        }
      }
    } catch {}
  }

  const nextPayerId = payer_id !== undefined ? payer_id : expense.payer_id;
  const amountChanged = Math.abs(Number(newAmount) - Number(expense.amount)) > 0.005;
  const payerChanged = nextPayerId !== expense.payer_id;
  const payersChanged = canonicalPayers(finalPayersData) !== prevPayersCanonical;
  const splitsChanged = Boolean(resolvedSplits) && (
    Object.keys(resolvedSplits).length !== Object.keys(prevSplitsMap).length ||
    Object.entries(resolvedSplits).some(([mid, sh]) => !Number.isFinite(prevSplitsMap[mid]) || Math.abs(prevSplitsMap[mid] - Number(sh)) > 0.005)
  );
  const balanceAffected = amountChanged || payerChanged || payersChanged || splitsChanged;
  let result;
  try {
    result = transaction(() => {
      if (updates.length > 0) {
        runOnce(`UPDATE expenses SET ${updates.join(', ')} WHERE id = ?`, ...values, expense.id);
      }
      if (resolvedSplits) {
        runOnce('DELETE FROM splits WHERE expense_id = ?', expense.id);
        for (const [mid, share] of Object.entries(resolvedSplits)) {
          runOnce('INSERT INTO splits (expense_id, member_id, share) VALUES (?, ?, ?)', expense.id, mid, share);
        }
      }
      if (balanceAffected) {
        runOnce('UPDATE groups SET expenses_updated_at = ? WHERE id = ?', new Date().toISOString(), group.id);
      }
      const prevPayerName = memberNameById.get(expense.payer_id) || null;
      const nextPayerId = req.body.payer_id || expense.payer_id;
      const nextPayerName = memberNameById.get(nextPayerId) || prevPayerName;
      auditLog(req, 'update', 'expense', expense.id, {
        ...req.body,
        amount: newAmount,
        ...(resolvedCurrencyFields.currency ? resolvedCurrencyFields : {}),
        payer: nextPayerName,
        prev_description: expense.description,
        prev_amount: expense.amount,
        prev_payer: prevPayerName,
      });
      const updated = getOnce('SELECT * FROM expenses WHERE id = ?', expense.id);
      const splits = allOnce('SELECT s.member_id, s.share, m.name as member_name FROM splits s JOIN members m ON s.member_id = m.id WHERE s.expense_id = ?', expense.id);
      return { ...updated, splits };
    });
  } catch (err) {
    if (isBusyError(err)) return res.status(503).json({ error: BUSY_ERROR_MSG });
    console.error(err);
    return res.status(500).json({ error: 'Failed to update expense' });
  }

  res.json(result);
}));

app.delete('/api/v1/groups/:code/expenses/:id', asyncRoute(async (req, res) => {
  const group = req.group || getGroupByCode(req.params.code);
  if (!group) return res.status(404).json({ error: 'Group not found' });
  const auth = await requireActorOrAdmin(req, group);
  if (!auth.ok) return res.status(401).json({ error: auth.error });
  const expense = getOnce('SELECT * FROM expenses WHERE id = ? AND group_id = ?', req.params.id, group.id);
  if (!expense) return res.status(404).json({ error: 'Expense not found' });
  const filesToUnlink = [];
  transaction(() => {
    runOnce('DELETE FROM splits WHERE expense_id = ?', req.params.id);
    runOnce('DELETE FROM expenses WHERE id = ?', req.params.id);
    // Delete associated attachments safely within UPLOAD_DIR after commit
    deleteAttachmentsForExpense(req.params.id, filesToUnlink);
    runOnce('UPDATE groups SET expenses_updated_at = ? WHERE id = ?', new Date().toISOString(), group.id);
    auditLog(req, 'delete', 'expense', req.params.id, expense);
  });
  unlinkFilesBestEffort(filesToUnlink);
  res.json({ success: true });
}));

// ==================== ATTACHMENT ROUTES ====================

async function requireExpenseBeforeUpload(req, res, next) {
  const group = req.group || getGroupByCode(req.params.code);
  if (!group) return res.status(404).json({ error: 'Group not found' });
  const auth = await requireActorOrAdmin(req, group);
  if (!auth.ok) return res.status(401).json({ error: auth.error });
  const expense = getOnce('SELECT * FROM expenses WHERE id = ? AND group_id = ?', req.params.id, group.id);
  if (!expense) return res.status(404).json({ error: 'Expense not found' });

  const clientIp = getClientIp(req);
  if (uploadLimiter.isLimited(clientIp)) {
    return res.status(429).json({ error: 'Too many uploads. Please try again later.' });
  }
  const expCount = getOnce('SELECT COUNT(*) AS c FROM attachments WHERE expense_id = ?', expense.id)?.c || 0;
  if (expCount >= MAX_ATTACHMENTS_PER_EXPENSE) {
    return res.status(400).json({ error: `Maximum ${MAX_ATTACHMENTS_PER_EXPENSE} attachments per expense` });
  }
  const grpCount = getOnce(
    'SELECT COUNT(*) AS c FROM attachments a JOIN expenses e ON a.expense_id = e.id WHERE e.group_id = ?',
    group.id
  )?.c || 0;
  if (grpCount >= MAX_ATTACHMENTS_PER_GROUP) {
    return res.status(400).json({ error: `Maximum ${MAX_ATTACHMENTS_PER_GROUP} attachments per group` });
  }

  uploadLimiter.hit(clientIp);
  req._group = group;
  req._expense = expense;
  next();
}

// Upload receipt to an expense
app.post('/api/v1/groups/:code/expenses/:id/attachments', asyncRoute(requireExpenseBeforeUpload), upload.single('receipt'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No file uploaded' });

  if (!matchesUploadMagicBytes(req.file.path, req.file.mimetype)) {
    unlinkFilesBestEffort([req.file.path]);
    return res.status(400).json({ error: 'Uploaded file content does not match its declared file type' });
  }

  const id = uuidv4();
  try {
    transaction(() => {
      runOnce('INSERT INTO attachments (id, expense_id, filename, mimetype, size, path) VALUES (?, ?, ?, ?, ?, ?)',
        id, req.params.id, req.file.originalname, req.file.mimetype, req.file.size, req.file.path);
      auditLog(req, 'upload', 'attachment', id, { expense_id: req.params.id, filename: req.file.originalname });
    });
  } catch (err) {
    unlinkFilesBestEffort([req.file.path]);
    if (isBusyError(err)) return res.status(503).json({ error: BUSY_ERROR_MSG });
    throw err;
  }
  res.status(201).json({ id, filename: req.file.originalname, mimetype: req.file.mimetype, size: req.file.size });
});

// List attachments for an expense
app.get('/api/v1/groups/:code/expenses/:id/attachments', (req, res) => {
  const group = req.group || getGroupByCode(req.params.code);
  if (!group) return res.status(404).json({ error: 'Group not found' });
  const expense = getOnce('SELECT id FROM expenses WHERE id = ? AND group_id = ?', req.params.id, group.id);
  if (!expense) return res.status(404).json({ error: 'Expense not found' });
  const attachments = allOnce('SELECT id, filename, mimetype, size, created_at FROM attachments WHERE expense_id = ?', req.params.id);
  res.json(attachments);
});

// Serve attachment file (group-scoped)
app.get('/api/v1/groups/:code/attachments/:id/file', (req, res) => {
  const group = req.group;
  const att = getOnce(
    'SELECT a.* FROM attachments a JOIN expenses e ON a.expense_id = e.id WHERE a.id = ? AND e.group_id = ?',
    req.params.id, group.id
  );
  if (!att) return res.status(404).json({ error: 'Attachment not found' });
  let filePath = att.path;
  if (!filePath || !isInsideUploadDir(filePath) || !fs.existsSync(filePath)) {
    const fallback = path.join(UPLOAD_DIR, path.basename(filePath || ''));
    if (filePath && isInsideUploadDir(fallback) && fs.existsSync(fallback)) {
      filePath = fallback;
    } else {
      return res.status(404).json({ error: 'File not found on disk' });
    }
  }
  const safeMime = ALLOWED_UPLOAD_MIMES.has((att.mimetype || '').toLowerCase())
    ? att.mimetype.toLowerCase()
    : 'application/octet-stream';
  res.type(safeMime);
  res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
  res.removeHeader('Pragma');
  res.removeHeader('Expires');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
  const safeName = String(att.filename || 'attachment').replace(/["\\\r\n]/g, '_');
  res.setHeader('Content-Disposition', `inline; filename="${safeName}"`);
  res.sendFile(path.resolve(filePath), { cacheControl: false });
});

// Delete attachment (group-scoped; requires in-group member or admin)
app.delete('/api/v1/groups/:code/attachments/:id', asyncRoute(async (req, res) => {
  const group = req.group;
  const auth = await requireActorOrAdmin(req, group);
  if (!auth.ok) return res.status(401).json({ error: auth.error });
  const att = getOnce(
    'SELECT a.* FROM attachments a JOIN expenses e ON a.expense_id = e.id WHERE a.id = ? AND e.group_id = ?',
    req.params.id, group.id
  );
  if (!att) return res.status(404).json({ error: 'Attachment not found' });
  transaction(() => {
    runOnce('DELETE FROM attachments WHERE id = ?', req.params.id);
    auditLog(req, 'delete', 'attachment', req.params.id, { filename: att.filename });
  });
  unlinkFilesBestEffort([att.path]);
  res.json({ success: true });
}));

// ==================== SETTLEMENT ROUTES ====================

app.post('/api/v1/groups/:code/settlements', asyncRoute(async (req, res) => {
  const group = req.group || getGroupByCode(req.params.code);
  if (!group) return res.status(404).json({ error: 'Group not found' });
  const auth = await requireActorOrAdmin(req, group);
  if (!auth.ok) return res.status(401).json({ error: auth.error });
  const { from_id, to_id, amount, settled_currency, settled_amount, exchange_rate } = req.body;
  const baseCur = group.base_currency || DEFAULT_CURRENCY;

  if (!from_id || !to_id) return res.status(400).json({ error: 'from_id and to_id are required' });
  if (from_id === to_id) return res.status(400).json({ error: 'Cannot settle with yourself' });
  if (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0) return res.status(400).json({ error: 'Amount must be greater than 0' });

  let resolvedSettledCurrency = null;
  let resolvedSettledAmount = null;
  let resolvedSettledRate = null;
  if (settled_currency !== undefined && settled_currency !== null && String(settled_currency).trim() !== '') {
    const normSettled = normalizeCurrencyCode(settled_currency);
    const curErr = validateCurrency(normSettled);
    if (curErr) return res.status(400).json({ error: curErr });
    if (normSettled !== baseCur) {
      const rateErr = validateExchangeRate(exchange_rate);
      if (rateErr) return res.status(400).json({ error: rateErr });
      const computedSettled = Math.round(amount * exchange_rate * 100) / 100;
      if (computedSettled <= 0) {
        return res.status(400).json({ error: 'Converted settlement amount must be greater than 0' });
      }
      if (settled_amount !== undefined && settled_amount !== null) {
        const candidateAmt = Number(settled_amount);
        if (!Number.isFinite(candidateAmt) || candidateAmt <= 0 || Math.abs(candidateAmt - computedSettled) > 0.02) {
          return res.status(400).json({ error: 'Converted settlement amount does not match amount × exchange_rate' });
        }
      }
      resolvedSettledCurrency = normSettled;
      resolvedSettledAmount = computedSettled;
      resolvedSettledRate = exchange_rate;
    }
  }

  const fromMember = getOnce('SELECT id, name FROM members WHERE id = ? AND group_id = ?', from_id, group.id);
  const toMember = getOnce('SELECT id, name FROM members WHERE id = ? AND group_id = ?', to_id, group.id);
  if (!fromMember || !toMember) return res.status(400).json({ error: 'Both parties must be members' });

  const debts = calculateSimplifiedDebtsFromDb(group.id);
  const outstandingFromTo = debts.transactions
    .filter(t => t.from.id === from_id && t.to.id === to_id)
    .reduce((sum, t) => sum + t.amount, 0);
  if (outstandingFromTo > 0 && amount > outstandingFromTo + 0.01) {
    return res.status(400).json({ error: `Amount exceeds what ${fromMember.name} owes ${toMember.name} (${formatMoney(outstandingFromTo, baseCur)})` });
  }

  const id = uuidv4();
  const roundedBaseAmt = Math.round(amount * 100) / 100;
  const createdAt = new Date().toISOString();
  try {
    const settlement = transaction(() => {
      runOnce(
        'INSERT INTO settlements (id, group_id, from_id, to_id, amount, settled_currency, settled_amount, exchange_rate, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        id, group.id, from_id, to_id, roundedBaseAmt, resolvedSettledCurrency, resolvedSettledAmount, resolvedSettledRate, createdAt
      );
      auditLog(req, 'create', 'settlement', id, {
        from: fromMember.name,
        to: toMember.name,
        amount: roundedBaseAmt,
        ...(resolvedSettledCurrency ? { settled_currency: resolvedSettledCurrency, settled_amount: resolvedSettledAmount, exchange_rate: resolvedSettledRate } : {}),
      });
      const row = getOnce(
        'SELECT s.*, m1.name as from_name, m2.name as to_name FROM settlements s JOIN members m1 ON s.from_id = m1.id JOIN members m2 ON s.to_id = m2.id WHERE s.id = ?',
        id
      );
      return { ...row, created_at: normalizeDbTime(row.created_at ?? null) };
    });
    res.status(201).json(settlement);
  } catch (err) {
    if (isBusyError(err)) return res.status(503).json({ error: BUSY_ERROR_MSG });
    console.error(err);
    res.status(500).json({ error: 'Failed to record settlement' });
  }
}));

app.delete('/api/v1/groups/:code/settlements/:id', asyncRoute(async (req, res) => {
  const group = req.group || getGroupByCode(req.params.code);
  if (!group) return res.status(404).json({ error: 'Group not found' });
  const auth = await requireActorOrAdmin(req, group);
  if (!auth.ok) return res.status(401).json({ error: auth.error });
  const settlement = getOnce('SELECT * FROM settlements WHERE id = ? AND group_id = ?', req.params.id, group.id);
  if (!settlement) return res.status(404).json({ error: 'Settlement not found' });

  // Confirmed settlements are netted into balances — they can't be cancelled, only disputed records corrected
  if (settlement.status === 'confirmed') {
    return res.status(400).json({ error: 'Confirmed settlements cannot be deleted' });
  }

  const filesToUnlink = [];
  transaction(() => {
    deleteAttachmentsForSettlement(req.params.id, filesToUnlink);
    runOnce('DELETE FROM settlements WHERE id = ?', req.params.id);
    const fromName = getOnce('SELECT name FROM members WHERE id = ?', settlement.from_id)?.name || '?';
    const toName = getOnce('SELECT name FROM members WHERE id = ?', settlement.to_id)?.name || '?';
    auditLog(req, 'delete', 'settlement', req.params.id, { from: fromName, to: toName, amount: settlement.amount, previous_status: settlement.status });
  });
  unlinkFilesBestEffort(filesToUnlink);
  res.json({ ok: true });
}));

app.patch('/api/v1/groups/:code/settlements/:id', asyncRoute(async (req, res) => {
  const group = req.group || getGroupByCode(req.params.code);
  if (!group) return res.status(404).json({ error: 'Group not found' });
  const auth = await requireActorOrAdmin(req, group);
  if (!auth.ok) return res.status(401).json({ error: auth.error });
  const settlement = getOnce('SELECT * FROM settlements WHERE id = ? AND group_id = ?', req.params.id, group.id);
  if (!settlement) return res.status(404).json({ error: 'Settlement not found' });

  const { status } = req.body;
  if (!['pending', 'confirmed', 'disputed'].includes(status)) {
    return res.status(400).json({ error: 'Status must be pending, confirmed, or disputed' });
  }

  const updated = transaction(() => {
    runOnce('UPDATE settlements SET status = ? WHERE id = ?', status, req.params.id);
    const fromName = getOnce('SELECT name FROM members WHERE id = ?', settlement.from_id)?.name || '?';
    const toName = getOnce('SELECT name FROM members WHERE id = ?', settlement.to_id)?.name || '?';
    const auditAction = status === 'pending' && settlement.status === 'confirmed' ? 'unconfirmed' : status;
    auditLog(req, auditAction, 'settlement', req.params.id, { from: fromName, to: toName, amount: settlement.amount, previous_status: settlement.status, status });
    const row = getOnce(
      'SELECT s.*, m1.name as from_name, m2.name as to_name FROM settlements s JOIN members m1 ON s.from_id = m1.id JOIN members m2 ON s.to_id = m2.id WHERE s.id = ?',
      req.params.id
    );
    return row ? { ...row, created_at: normalizeDbTime(row.created_at ?? null) } : row;
  });
  res.json(updated);
}));

// ==================== SETTLEMENT EVIDENCE ATTACHMENT ROUTES ====================

async function requireSettlementBeforeUpload(req, res, next) {
  const group = req.group || getGroupByCode(req.params.code);
  if (!group) return res.status(404).json({ error: 'Group not found' });
  const auth = await requireActorOrAdmin(req, group);
  if (!auth.ok) return res.status(401).json({ error: auth.error });
  const settlement = getOnce('SELECT * FROM settlements WHERE id = ? AND group_id = ?', req.params.id, group.id);
  if (!settlement) return res.status(404).json({ error: 'Settlement not found' });

  const clientIp = getClientIp(req);
  if (uploadLimiter.isLimited(clientIp)) {
    return res.status(429).json({ error: 'Too many uploads. Please try again later.' });
  }
  const sCount = getOnce('SELECT COUNT(*) AS c FROM settlement_attachments WHERE settlement_id = ?', settlement.id)?.c || 0;
  if (sCount >= MAX_ATTACHMENTS_PER_EXPENSE) {
    return res.status(400).json({ error: `Maximum ${MAX_ATTACHMENTS_PER_EXPENSE} attachments per settlement` });
  }
  const grpCount = getOnce(
    'SELECT COUNT(*) AS c FROM settlement_attachments a JOIN settlements s ON a.settlement_id = s.id WHERE s.group_id = ?',
    group.id
  )?.c || 0;
  if (grpCount >= MAX_ATTACHMENTS_PER_GROUP) {
    return res.status(400).json({ error: `Maximum ${MAX_ATTACHMENTS_PER_GROUP} settlement attachments per group` });
  }

  uploadLimiter.hit(clientIp);
  req._group = group;
  req._settlement = settlement;
  next();
}

app.post('/api/v1/groups/:code/settlements/:id/attachments', asyncRoute(requireSettlementBeforeUpload), upload.single('evidence'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No file uploaded' });

  if (!matchesUploadMagicBytes(req.file.path, req.file.mimetype)) {
    unlinkFilesBestEffort([req.file.path]);
    return res.status(400).json({ error: 'Uploaded file content does not match its declared file type' });
  }

  const id = uuidv4();
  try {
    transaction(() => {
      runOnce('INSERT INTO settlement_attachments (id, settlement_id, filename, mimetype, size, path) VALUES (?, ?, ?, ?, ?, ?)',
        id, req.params.id, req.file.originalname, req.file.mimetype, req.file.size, req.file.path);
      auditLog(req, 'upload', 'settlement_attachment', id, { settlement_id: req.params.id, filename: req.file.originalname });
    });
  } catch (err) {
    unlinkFilesBestEffort([req.file.path]);
    if (isBusyError(err)) return res.status(503).json({ error: BUSY_ERROR_MSG });
    throw err;
  }
  res.status(201).json({ id, filename: req.file.originalname, mimetype: req.file.mimetype, size: req.file.size });
});

app.get('/api/v1/groups/:code/settlements/:id/attachments', (req, res) => {
  const group = req.group || getGroupByCode(req.params.code);
  if (!group) return res.status(404).json({ error: 'Group not found' });
  const settlement = getOnce('SELECT id FROM settlements WHERE id = ? AND group_id = ?', req.params.id, group.id);
  if (!settlement) return res.status(404).json({ error: 'Settlement not found' });
  const attachments = allOnce(
    'SELECT id, filename, mimetype, size, created_at FROM settlement_attachments WHERE settlement_id = ? ORDER BY created_at ASC',
    req.params.id
  );
  res.json(attachments);
});

app.get('/api/v1/groups/:code/settlement-attachments/:id/file', (req, res) => {
  const group = req.group;
  const att = getOnce(
    'SELECT a.* FROM settlement_attachments a JOIN settlements s ON a.settlement_id = s.id WHERE a.id = ? AND s.group_id = ?',
    req.params.id, group.id
  );
  if (!att) return res.status(404).json({ error: 'Attachment not found' });
  let filePath = att.path;
  if (!filePath || !isInsideUploadDir(filePath) || !fs.existsSync(filePath)) {
    const fallback = path.join(UPLOAD_DIR, path.basename(filePath || ''));
    if (filePath && isInsideUploadDir(fallback) && fs.existsSync(fallback)) {
      filePath = fallback;
    } else {
      return res.status(404).json({ error: 'File not found on disk' });
    }
  }
  const safeMime = ALLOWED_UPLOAD_MIMES.has((att.mimetype || '').toLowerCase())
    ? att.mimetype.toLowerCase()
    : 'application/octet-stream';
  res.type(safeMime);
  res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
  res.removeHeader('Pragma');
  res.removeHeader('Expires');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
  const safeName = String(att.filename || 'evidence').replace(/["\\\r\n]/g, '_');
  res.setHeader('Content-Disposition', `inline; filename="${safeName}"`);
  res.sendFile(path.resolve(filePath), { cacheControl: false });
});

app.delete('/api/v1/groups/:code/settlement-attachments/:id', asyncRoute(async (req, res) => {
  const group = req.group;
  const auth = await requireActorOrAdmin(req, group);
  if (!auth.ok) return res.status(401).json({ error: auth.error });
  const att = getOnce(
    'SELECT a.* FROM settlement_attachments a JOIN settlements s ON a.settlement_id = s.id WHERE a.id = ? AND s.group_id = ?',
    req.params.id, group.id
  );
  if (!att) return res.status(404).json({ error: 'Attachment not found' });
  transaction(() => {
    runOnce('DELETE FROM settlement_attachments WHERE id = ?', req.params.id);
    auditLog(req, 'delete', 'settlement_attachment', req.params.id, { filename: att.filename });
  });
  unlinkFilesBestEffort([att.path]);
  res.json({ success: true });
}));

// ==================== NOTES ROUTES ====================

// Note JSON contract: { id, title, body, pinned, author_member_id, author_name,
// created_at, updated_at, revision }. author_name prefers the live member
// name, then the notes.author_name snapshot, then 'Former member'.
function noteJson(row) {
  return {
    id: row.id,
    title: row.title ?? null,
    body: row.body,
    pinned: !!row.pinned,
    author_member_id: row.author_member_id ?? null,
    author_name: row.live_name || row.author_name || 'Former member',
    created_at: normalizeDbTime(row.created_at),
    updated_at: normalizeDbTime(row.updated_at),
    revision: row.revision ?? 1,
  };
}

const NOTE_SELECT = 'SELECT n.*, m.name as live_name FROM notes n LEFT JOIN members m ON n.author_member_id = m.id';

function getNoteJson(noteId) {
  const row = getOnce(`${NOTE_SELECT} WHERE n.id = ?`, noteId);
  return row ? noteJson(row) : null;
}

function asObject(body) {
  return body && typeof body === 'object' && !Array.isArray(body) ? body : {};
}

app.post('/api/v1/groups/:code/notes', (req, res) => {
  const group = req.group || getGroupByCode(req.params.code);
  if (!group) return res.status(404).json({ error: 'Group not found' });
  const payload = asObject(req.body);
  const validationError = validateNote(payload);
  if (validationError) return res.status(400).json({ error: validationError });
  if (!req.actorId) return res.status(400).json({ error: 'X-Member-Id header required' });
  const author = getOnce('SELECT id, name FROM members WHERE id = ? AND group_id = ?', req.actorId, group.id);
  if (!author) return res.status(400).json({ error: 'Author must be a member of this group' });

  const id = uuidv4();
  const now = new Date().toISOString();
  const title = payload.title !== undefined ? (payload.title.trim() || null) : null;
  const body = payload.body.trim();
  try {
    const created = transaction(() => {
      runOnce(
        'INSERT INTO notes (id, group_id, author_member_id, title, body, pinned, created_at, updated_at, revision) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        id, group.id, author.id, title, body, payload.pinned ? 1 : 0, now, now, 1
      );
      auditLog(req, 'create', 'note', id, { title: title || body.slice(0, 50) });
      return getNoteJson(id);
    });
    res.status(201).json(created);
  } catch (err) {
    if (isBusyError(err)) return res.status(503).json({ error: BUSY_ERROR_MSG });
    console.error(err);
    res.status(500).json({ error: 'Failed to create note' });
  }
});

app.patch('/api/v1/groups/:code/notes/:id', asyncRoute(async (req, res) => {
  const group = req.group || getGroupByCode(req.params.code);
  if (!group) return res.status(404).json({ error: 'Group not found' });
  const auth = await requireActorOrAdmin(req, group);
  if (!auth.ok) return res.status(401).json({ error: auth.error });
  const payload = asObject(req.body);
  const validationError = validateNotePatch(payload);
  if (validationError) return res.status(400).json({ error: validationError });

  const note = getOnce('SELECT * FROM notes WHERE id = ? AND group_id = ?', req.params.id, group.id);
  if (!note) return res.status(404).json({ error: 'Note not found' });

  // Optimistic concurrency: a matching integer expected_revision is required
  // to apply the edit; a stale one returns the current note for a 409.
  if (payload.expected_revision !== undefined && payload.expected_revision !== note.revision) {
    return res.status(409).json({ error: 'Note was edited by someone else', note: getNoteJson(req.params.id) });
  }

  const hasContent = ['title', 'body', 'pinned'].some(k => payload[k] !== undefined);
  const sets = [];
  const values = [];
  if (payload.title !== undefined) {
    sets.push('title = ?');
    values.push(payload.title.trim() || null);
  }
  if (payload.body !== undefined) {
    sets.push('body = ?');
    values.push(payload.body.trim());
  }
  if (payload.pinned !== undefined) {
    sets.push('pinned = ?');
    values.push(payload.pinned ? 1 : 0);
  }
  if (hasContent) {
    sets.push('revision = revision + 1');
    sets.push('updated_at = ?');
    values.push(new Date().toISOString());
  }

  try {
    const updated = transaction(() => {
      if (sets.length > 0) {
        runOnce(`UPDATE notes SET ${sets.join(', ')} WHERE id = ?`, ...values, req.params.id);
      }
      auditLog(req, 'update', 'note', req.params.id, {
        ...(payload.title !== undefined ? { title: payload.title.trim() } : {}),
        ...(payload.body !== undefined ? { body: payload.body.trim().slice(0, 50) } : {}),
        ...(payload.pinned !== undefined ? { pinned: payload.pinned } : {}),
      });
      return getNoteJson(req.params.id);
    });
    res.json(updated);
  } catch (err) {
    if (isBusyError(err)) return res.status(503).json({ error: BUSY_ERROR_MSG });
    console.error(err);
    res.status(500).json({ error: 'Failed to update note' });
  }
}));

app.delete('/api/v1/groups/:code/notes/:id', asyncRoute(async (req, res) => {
  const group = req.group || getGroupByCode(req.params.code);
  if (!group) return res.status(404).json({ error: 'Group not found' });
  const auth = await requireActorOrAdmin(req, group);
  if (!auth.ok) return res.status(401).json({ error: auth.error });
  const note = getOnce('SELECT * FROM notes WHERE id = ? AND group_id = ?', req.params.id, group.id);
  if (!note) return res.status(404).json({ error: 'Note not found' });

  try {
    transaction(() => {
      runOnce('DELETE FROM notes WHERE id = ?', req.params.id);
      auditLog(req, 'delete', 'note', req.params.id, { title: note.title || note.body.slice(0, 50) });
    });
    res.json({ ok: true });
  } catch (err) {
    if (isBusyError(err)) return res.status(503).json({ error: BUSY_ERROR_MSG });
    console.error(err);
    res.status(500).json({ error: 'Failed to delete note' });
  }
}));

// ==================== GROUP UTILITIES (info / stay / travel plans / lists) ===

// Datetime fields here are LOCAL wall-clock text as typed by users — stored
// verbatim (trimmed), never converted to UTC. ISO timestamps (created_at /
// updated_at) are new Date().toISOString().

function stayJson(row) {
  return {
    id: row.id,
    title: row.title ?? null,
    address: row.address ?? null,
    listing_url: row.listing_url ?? null,
    checkin_at: row.checkin_at ?? null,
    checkout_at: row.checkout_at ?? null,
    timezone: row.timezone ?? null,
    instructions: row.instructions ?? null,
    parking: row.parking ?? null,
    wifi: row.wifi ?? null,
    contact_name: row.contact_name ?? null,
    contact_phone: row.contact_phone ?? null,
    created_at: normalizeDbTime(row.created_at),
    updated_at: normalizeDbTime(row.updated_at),
    revision: row.revision ?? 1,
  };
}

function travelPlanJson(row) {
  const memberName = '_member_name' in row
    ? row._member_name
    : (row.member_id ? (getOnce('SELECT name FROM members WHERE id = ?', row.member_id)?.name ?? null) : null);
  const pickupName = '_pickup_name' in row
    ? row._pickup_name
    : (row.pickup_by ? (getOnce('SELECT name FROM members WHERE id = ?', row.pickup_by)?.name ?? null) : null);
  return {
    id: row.id,
    member_id: row.member_id,
    member_name: memberName ?? null,
    arrival_at: row.arrival_at ?? null,
    arrival_place: row.arrival_place ?? null,
    arrival_detail: row.arrival_detail ?? null,
    departure_at: row.departure_at ?? null,
    departure_place: row.departure_place ?? null,
    pickup_requested: !!row.pickup_requested,
    pickup_by: row.pickup_by ?? null,
    pickup_by_name: pickupName ?? null,
    status: row.status ?? null,
    notes: row.notes ?? null,
    updated_at: normalizeDbTime(row.updated_at),
    revision: row.revision ?? 1,
  };
}

function listJson(row, items) {
  return {
    id: row.id,
    title: row.title,
    kind: row.kind ?? null,
    created_at: normalizeDbTime(row.created_at),
    revision: row.revision ?? 1,
    ...(items !== undefined ? { items } : {}),
  };
}

function listItemJson(row) {
  const assigneeName = '_assignee_name' in row
    ? row._assignee_name
    : (row.assignee_id ? (getOnce('SELECT name FROM members WHERE id = ?', row.assignee_id)?.name ?? null) : null);
  return {
    id: row.id,
    list_id: row.list_id,
    text: row.text,
    assignee_id: row.assignee_id ?? null,
    assignee_name: assigneeName ?? null,
    done: !!row.done,
    position: row.position,
    revision: row.revision ?? 1,
    updated_at: normalizeDbTime(row.updated_at),
  };
}

// Normalize a present payload value: trimmed string, empty -> null, non-string
// (validated null) -> null.
function normField(v) {
  return typeof v === 'string' ? (v.trim() || null) : null;
}

// Every mutation requires X-Member-Id naming a member of THIS group.
function requireActorMember(req, group) {
  if (!req.actorId) return { error: 'X-Member-Id header required' };
  const actor = getOnce('SELECT id FROM members WHERE id = ? AND group_id = ?', req.actorId, group.id);
  if (!actor) return { error: 'Actor must be a member of this group' };
  return { actor };
}

function memberOfGroup(memberId, group) {
  return getOnce('SELECT id, name FROM members WHERE id = ? AND group_id = ?', memberId, group.id);
}

// Lightweight group info: stay/travel_plans/lists(+items) plus counts. No
// financial recomputation (the ledger reads keep their own paths).
app.get('/api/v1/groups/:code/info', (req, res) => {
  const group = req.group;

  const stayRow = getOnce('SELECT * FROM stay WHERE group_id = ?', group.id);
  const stay = stayRow ? stayJson(stayRow) : null;

  const plans = allOnce(
    `SELECT tp.*, m1.name AS _member_name, m2.name AS _pickup_name
     FROM travel_plans tp
     LEFT JOIN members m1 ON tp.member_id = m1.id
     LEFT JOIN members m2 ON tp.pickup_by = m2.id
     WHERE tp.group_id = ?
     ORDER BY tp.created_at ASC`,
    group.id
  ).map(travelPlanJson);

  const listRows = allOnce('SELECT * FROM lists WHERE group_id = ? ORDER BY created_at ASC', group.id);
  const allItems = allOnce(
    `SELECT li.*, m.name AS _assignee_name
     FROM list_items li
     JOIN lists l ON li.list_id = l.id
     LEFT JOIN members m ON li.assignee_id = m.id
     WHERE l.group_id = ?
     ORDER BY li.position ASC, li.created_at ASC`,
    group.id
  );
  const itemsByList = new Map();
  for (const row of allItems) {
    let bucket = itemsByList.get(row.list_id);
    if (!bucket) {
      bucket = [];
      itemsByList.set(row.list_id, bucket);
    }
    bucket.push(listItemJson(row));
  }
  const lists = listRows.map(l => listJson(l, itemsByList.get(l.id) || []));

  const noteCount = getOnce('SELECT COUNT(*) AS c FROM notes WHERE group_id = ?', group.id).c;
  res.json({
    stay,
    travel_plans: plans,
    lists,
    counts: {
      stay: stay ? 1 : 0,
      travel_plans: plans.length,
      lists: lists.length,
      list_items: allItems.length,
      notes: noteCount,
    },
  });
});

const STAY_KEYS = ['title', 'address', 'listing_url', 'checkin_at', 'checkout_at', 'timezone',
  'instructions', 'parking', 'wifi', 'contact_name', 'contact_phone'];

// Stay singleton per group: PUT upserts. Absent expected_revision =
// unconditional update; a present integer != current revision -> 409.
app.put('/api/v1/groups/:code/stay', (req, res) => {
  const group = req.group || getGroupByCode(req.params.code);
  if (!group) return res.status(404).json({ error: 'Group not found' });
  const payload = asObject(req.body);
  const validationError = validateStay(payload);
  if (validationError) return res.status(400).json({ error: validationError });
  const { error: actorError } = requireActorMember(req, group);
  if (actorError) return res.status(400).json({ error: actorError });

  try {
    const existing = getOnce('SELECT * FROM stay WHERE group_id = ?', group.id);
    if (existing && payload.expected_revision !== undefined && payload.expected_revision !== existing.revision) {
      return res.status(409).json({ error: 'Stay was updated by someone else', stay: stayJson(existing) });
    }

    if (!existing) {
      const id = uuidv4();
      const now = new Date().toISOString();
      const created = transaction(() => {
        runOnce(
          'INSERT INTO stay (id, group_id, title, address, listing_url, checkin_at, checkout_at, timezone, instructions, parking, wifi, contact_name, contact_phone, created_at, updated_at, revision) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1)',
          id, group.id,
          normField(payload.title), normField(payload.address), normField(payload.listing_url),
          normField(payload.checkin_at), normField(payload.checkout_at), normField(payload.timezone),
          normField(payload.instructions), normField(payload.parking), normField(payload.wifi),
          normField(payload.contact_name), normField(payload.contact_phone),
          now, now
        );
        auditLog(req, 'create', 'stay', id, { title: normField(payload.title) });
        return stayJson(getOnce('SELECT * FROM stay WHERE id = ?', id));
      });
      return res.json(created);
    }

    const sets = [];
    const values = [];
    let changed = false;
    for (const k of STAY_KEYS) {
      if (payload[k] === undefined) continue;
      const v = normField(payload[k]);
      if (v !== (existing[k] ?? null)) changed = true;
      sets.push(`${k} = ?`);
      values.push(v);
    }
    const updated = changed ? transaction(() => {
      sets.push('revision = revision + 1', 'updated_at = ?');
      values.push(new Date().toISOString());
      runOnce(`UPDATE stay SET ${sets.join(', ')} WHERE id = ?`, ...values, existing.id);
      auditLog(req, 'update', 'stay', existing.id,
        Object.fromEntries(STAY_KEYS.filter(k => payload[k] !== undefined).map(k => [k, payload[k]])));
      return stayJson(getOnce('SELECT * FROM stay WHERE id = ?', existing.id));
    }) : stayJson(existing);
    res.json(updated);
  } catch (err) {
    if (isBusyError(err)) return res.status(503).json({ error: BUSY_ERROR_MSG });
    console.error(err);
    res.status(500).json({ error: 'Failed to save stay' });
  }
});

app.delete('/api/v1/groups/:code/stay', (req, res) => {
  const group = req.group || getGroupByCode(req.params.code);
  if (!group) return res.status(404).json({ error: 'Group not found' });
  const { error: actorError } = requireActorMember(req, group);
  if (actorError) return res.status(400).json({ error: actorError });
  const existing = getOnce('SELECT * FROM stay WHERE group_id = ?', group.id);
  if (existing) {
    transaction(() => {
      runOnce('DELETE FROM stay WHERE id = ?', existing.id);
      auditLog(req, 'delete', 'stay', existing.id, { title: existing.title });
    });
  }
  res.json({ ok: true });
});

const TRAVEL_KEYS = ['arrival_at', 'arrival_place', 'arrival_detail', 'departure_at',
  'departure_place', 'pickup_requested', 'pickup_by', 'status', 'notes'];

// One travel plan per (group, member): PUT upserts for that member.
app.put('/api/v1/groups/:code/travel-plans/:memberId', (req, res) => {
  const group = req.group || getGroupByCode(req.params.code);
  if (!group) return res.status(404).json({ error: 'Group not found' });
  const member = memberOfGroup(req.params.memberId, group);
  if (!member) return res.status(400).json({ error: 'Member must be in this group' });
  const payload = asObject(req.body);
  const validationError = validateTravelPlan(payload);
  if (validationError) return res.status(400).json({ error: validationError });
  const { error: actorError } = requireActorMember(req, group);
  if (actorError) return res.status(400).json({ error: actorError });
  if (payload.pickup_by != null && !memberOfGroup(payload.pickup_by, group)) {
    return res.status(400).json({ error: 'pickup_by must be a member of this group' });
  }

  try {
    const existing = getOnce('SELECT * FROM travel_plans WHERE group_id = ? AND member_id = ?', group.id, member.id);
    if (existing && payload.expected_revision !== undefined && payload.expected_revision !== existing.revision) {
      return res.status(409).json({ error: 'Travel plan was updated by someone else', travel_plan: travelPlanJson(existing) });
    }

    if (!existing) {
      const id = uuidv4();
      const now = new Date().toISOString();
      const created = transaction(() => {
        runOnce(
          'INSERT INTO travel_plans (id, group_id, member_id, arrival_at, arrival_place, arrival_detail, departure_at, departure_place, pickup_requested, pickup_by, status, notes, created_at, updated_at, revision) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,1)',
          id, group.id, member.id,
          normField(payload.arrival_at), normField(payload.arrival_place), normField(payload.arrival_detail),
          normField(payload.departure_at), normField(payload.departure_place),
          payload.pickup_requested ? 1 : 0, payload.pickup_by ?? null,
          normField(payload.status), normField(payload.notes),
          now, now
        );
        auditLog(req, 'create', 'travel_plan', id, { member: member.name });
        return travelPlanJson(getOnce('SELECT * FROM travel_plans WHERE id = ?', id));
      });
      return res.json(created);
    }

    const sets = [];
    const values = [];
    let changed = false;
    for (const k of TRAVEL_KEYS) {
      if (payload[k] === undefined) continue;
      let v;
      if (k === 'pickup_requested') v = payload.pickup_requested ? 1 : 0;
      else if (k === 'pickup_by') v = payload.pickup_by ?? null;
      else v = normField(payload[k]);
      if (v !== (existing[k] ?? null)) changed = true;
      sets.push(`${k} = ?`);
      values.push(v);
    }
    const updated = changed ? transaction(() => {
      sets.push('revision = revision + 1', 'updated_at = ?');
      values.push(new Date().toISOString());
      runOnce(`UPDATE travel_plans SET ${sets.join(', ')} WHERE id = ?`, ...values, existing.id);
      auditLog(req, 'update', 'travel_plan', existing.id, { member: member.name });
      return travelPlanJson(getOnce('SELECT * FROM travel_plans WHERE id = ?', existing.id));
    }) : travelPlanJson(existing);
    res.json(updated);
  } catch (err) {
    if (isBusyError(err)) return res.status(503).json({ error: BUSY_ERROR_MSG });
    console.error(err);
    res.status(500).json({ error: 'Failed to save travel plan' });
  }
});

app.delete('/api/v1/groups/:code/travel-plans/:memberId', (req, res) => {
  const group = req.group || getGroupByCode(req.params.code);
  if (!group) return res.status(404).json({ error: 'Group not found' });
  const { error: actorError } = requireActorMember(req, group);
  if (actorError) return res.status(400).json({ error: actorError });
  const plan = getOnce('SELECT * FROM travel_plans WHERE group_id = ? AND member_id = ?', group.id, req.params.memberId);
  if (plan) {
    transaction(() => {
      runOnce('DELETE FROM travel_plans WHERE id = ?', plan.id);
      auditLog(req, 'delete', 'travel_plan', plan.id, {});
    });
  }
  res.json({ ok: true });
});

app.post('/api/v1/groups/:code/lists', (req, res) => {
  const group = req.group || getGroupByCode(req.params.code);
  if (!group) return res.status(404).json({ error: 'Group not found' });
  const payload = asObject(req.body);
  const validationError = validateList(payload);
  if (validationError) return res.status(400).json({ error: validationError });
  const { error: actorError } = requireActorMember(req, group);
  if (actorError) return res.status(400).json({ error: actorError });

  try {
    const id = uuidv4();
    const created = transaction(() => {
      runOnce(
        'INSERT INTO lists (id, group_id, title, kind, created_at, revision) VALUES (?,?,?,?,?,1)',
        id, group.id, payload.title.trim(), payload.kind ?? null, new Date().toISOString()
      );
      auditLog(req, 'create', 'list', id, { title: payload.title.trim(), kind: payload.kind ?? null });
      return listJson(getOnce('SELECT * FROM lists WHERE id = ?', id));
    });
    res.status(201).json(created);
  } catch (err) {
    if (isBusyError(err)) return res.status(503).json({ error: BUSY_ERROR_MSG });
    console.error(err);
    res.status(500).json({ error: 'Failed to create list' });
  }
});

app.patch('/api/v1/groups/:code/lists/:id', (req, res) => {
  const group = req.group || getGroupByCode(req.params.code);
  if (!group) return res.status(404).json({ error: 'Group not found' });
  const list = getOnce('SELECT * FROM lists WHERE id = ? AND group_id = ?', req.params.id, group.id);
  if (!list) return res.status(404).json({ error: 'List not found' });
  const payload = asObject(req.body);
  const validationError = validateListPatch(payload);
  if (validationError) return res.status(400).json({ error: validationError });
  const { error: actorError } = requireActorMember(req, group);
  if (actorError) return res.status(400).json({ error: actorError });

  if (payload.expected_revision !== undefined && payload.expected_revision !== list.revision) {
    return res.status(409).json({ error: 'List was updated by someone else', list: listJson(list) });
  }

  try {
    const sets = [];
    const values = [];
    let changed = false;
    if (payload.title !== undefined) {
      if (payload.title.trim() !== list.title) changed = true;
      sets.push('title = ?');
      values.push(payload.title.trim());
    }
    if (payload.kind !== undefined) {
      if ((payload.kind ?? null) !== (list.kind ?? null)) changed = true;
      sets.push('kind = ?');
      values.push(payload.kind ?? null);
    }
    const updated = changed ? transaction(() => {
      sets.push('revision = revision + 1');
      runOnce(`UPDATE lists SET ${sets.join(', ')} WHERE id = ?`, ...values, list.id);
      auditLog(req, 'update', 'list', list.id, {
        ...(payload.title !== undefined ? { title: payload.title.trim() } : {}),
        ...(payload.kind !== undefined ? { kind: payload.kind ?? null } : {}),
      });
      return listJson(getOnce('SELECT * FROM lists WHERE id = ?', list.id));
    }) : listJson(list);
    res.json(updated);
  } catch (err) {
    if (isBusyError(err)) return res.status(503).json({ error: BUSY_ERROR_MSG });
    console.error(err);
    res.status(500).json({ error: 'Failed to update list' });
  }
});

app.delete('/api/v1/groups/:code/lists/:id', (req, res) => {
  const group = req.group || getGroupByCode(req.params.code);
  if (!group) return res.status(404).json({ error: 'Group not found' });
  const { error: actorError } = requireActorMember(req, group);
  if (actorError) return res.status(400).json({ error: actorError });
  const list = getOnce('SELECT * FROM lists WHERE id = ? AND group_id = ?', req.params.id, group.id);
  if (!list) return res.status(404).json({ error: 'List not found' });
  transaction(() => {
    runOnce('DELETE FROM list_items WHERE list_id = ?', list.id);
    runOnce('DELETE FROM lists WHERE id = ?', list.id);
    auditLog(req, 'delete', 'list', list.id, { title: list.title });
  });
  res.json({ ok: true });
});

app.post('/api/v1/groups/:code/lists/:id/items', (req, res) => {
  const group = req.group || getGroupByCode(req.params.code);
  if (!group) return res.status(404).json({ error: 'Group not found' });
  const list = getOnce('SELECT * FROM lists WHERE id = ? AND group_id = ?', req.params.id, group.id);
  if (!list) return res.status(404).json({ error: 'List not found' });
  const payload = asObject(req.body);
  const validationError = validateListItem(payload);
  if (validationError) return res.status(400).json({ error: validationError });
  const { error: actorError } = requireActorMember(req, group);
  if (actorError) return res.status(400).json({ error: actorError });
  if (payload.assignee_id != null && !memberOfGroup(payload.assignee_id, group)) {
    return res.status(400).json({ error: 'Assignee must be a member of this group' });
  }

  try {
    const id = uuidv4();
    const now = new Date().toISOString();
    const created = transaction(() => {
      const position = getOnce(
        'SELECT COALESCE(MAX(position), 0) + 1 AS p FROM list_items WHERE list_id = ?', list.id
      ).p;
      runOnce(
        'INSERT INTO list_items (id, list_id, text, assignee_id, done, position, created_at, updated_at, revision) VALUES (?,?,?,?,0,?,?,?,1)',
        id, list.id, payload.text.trim(), payload.assignee_id ?? null, position, now, now
      );
      auditLog(req, 'create', 'list_item', id, { text: payload.text.trim(), list_id: list.id });
      return listItemJson(getOnce('SELECT * FROM list_items WHERE id = ?', id));
    });
    res.status(201).json(created);
  } catch (err) {
    if (isBusyError(err)) return res.status(503).json({ error: BUSY_ERROR_MSG });
    console.error(err);
    res.status(500).json({ error: 'Failed to create list item' });
  }
});

// Items are addressed globally by id but always resolved through their list's
// group, so a foreign item id never leaks across groups.
app.patch('/api/v1/groups/:code/items/:itemId', (req, res) => {
  const group = req.group || getGroupByCode(req.params.code);
  if (!group) return res.status(404).json({ error: 'Group not found' });
  const item = getOnce(
    'SELECT li.* FROM list_items li JOIN lists l ON li.list_id = l.id WHERE li.id = ? AND l.group_id = ?',
    req.params.itemId, group.id
  );
  if (!item) return res.status(404).json({ error: 'List item not found' });
  const payload = asObject(req.body);
  const validationError = validateListItemPatch(payload);
  if (validationError) return res.status(400).json({ error: validationError });
  const { error: actorError } = requireActorMember(req, group);
  if (actorError) return res.status(400).json({ error: actorError });
  if (payload.assignee_id != null && !memberOfGroup(payload.assignee_id, group)) {
    return res.status(400).json({ error: 'Assignee must be a member of this group' });
  }

  if (payload.expected_revision !== undefined && payload.expected_revision !== item.revision) {
    return res.status(409).json({ error: 'Item was updated by someone else', item: listItemJson(item) });
  }

  try {
    const sets = [];
    const values = [];
    let changed = false;
    if (payload.text !== undefined) {
      if (payload.text.trim() !== item.text) changed = true;
      sets.push('text = ?');
      values.push(payload.text.trim());
    }
    if (payload.assignee_id !== undefined) {
      if ((payload.assignee_id ?? null) !== (item.assignee_id ?? null)) changed = true;
      sets.push('assignee_id = ?');
      values.push(payload.assignee_id ?? null);
    }
    if (payload.done !== undefined) {
      if ((payload.done ? 1 : 0) !== item.done) changed = true;
      sets.push('done = ?');
      values.push(payload.done ? 1 : 0);
    }
    const updated = changed ? transaction(() => {
      sets.push('revision = revision + 1', 'updated_at = ?');
      values.push(new Date().toISOString());
      runOnce(`UPDATE list_items SET ${sets.join(', ')} WHERE id = ?`, ...values, item.id);
      auditLog(req, 'update', 'list_item', item.id, {
        ...(payload.text !== undefined ? { text: payload.text.trim() } : {}),
        ...(payload.assignee_id !== undefined ? { assignee_id: payload.assignee_id ?? null } : {}),
        ...(payload.done !== undefined ? { done: payload.done } : {}),
      });
      return listItemJson(getOnce('SELECT * FROM list_items WHERE id = ?', item.id));
    }) : listItemJson(item);
    res.json(updated);
  } catch (err) {
    if (isBusyError(err)) return res.status(503).json({ error: BUSY_ERROR_MSG });
    console.error(err);
    res.status(500).json({ error: 'Failed to update list item' });
  }
});

app.delete('/api/v1/groups/:code/items/:itemId', (req, res) => {
  const group = req.group || getGroupByCode(req.params.code);
  if (!group) return res.status(404).json({ error: 'Group not found' });
  const { error: actorError } = requireActorMember(req, group);
  if (actorError) return res.status(400).json({ error: actorError });
  const item = getOnce(
    'SELECT li.* FROM list_items li JOIN lists l ON li.list_id = l.id WHERE li.id = ? AND l.group_id = ?',
    req.params.itemId, group.id
  );
  if (!item) return res.status(404).json({ error: 'List item not found' });
  transaction(() => {
    runOnce('DELETE FROM list_items WHERE id = ?', item.id);
    auditLog(req, 'delete', 'list_item', item.id, { text: item.text });
  });
  res.json({ ok: true });
});

// ==================== ERROR HANDLER ====================

app.use((err, req, res, next) => {
  if (!err) return next();
  if (err instanceof multer.MulterError) {
    if (err.code === 'LIMIT_FILE_SIZE') {
      return res.status(413).json({ error: 'File too large (maximum 10MB)' });
    }
    return res.status(400).json({ error: err.message || 'Upload error' });
  }
  if (err.code === 'INVALID_FILE_TYPE') {
    return res.status(400).json({ error: err.message });
  }
  if (err.status === 400 && (err.type === 'entity.parse.failed' || err instanceof SyntaxError)) {
    return res.status(400).json({ error: 'Invalid JSON body' });
  }
  if (err.status === 413 || err.type === 'entity.too.large') {
    return res.status(413).json({ error: 'Request payload too large' });
  }
  if (isBusyError(err)) {
    return res.status(503).json({ error: BUSY_ERROR_MSG });
  }
  console.error('Unhandled API error:', err);
  return res.status(500).json({ error: 'Internal server error' });
});

// ==================== START ====================

async function start() {
  await initDb();
  const PORT = process.env.PORT || 3001;
  const HOST = process.env.HOST || '127.0.0.1';
  const server = app.listen(PORT, HOST, () => {
    console.log(`SplitDumb server running on ${HOST}:${PORT}`);
  });
  let shuttingDown = false;
  const shutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    server.close(() => {
      closeDb();
      process.exit(0);
    });
    setTimeout(() => {
      try { closeDb(); } catch {}
      process.exit(0);
    }, 5000).unref();
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
  return server;
}

// Export for sub-app mounting; auto-start only when run directly
module.exports = {
  app,
  start,
  _resetRateLimiters: () => {
    missingGroupLimiter.reset();
    uploadLimiter.reset();
    inviteLimiter.reset();
  },
};

if (require.main === module) {
  start().catch(err => {
    console.error('Failed to start:', err);
    process.exit(1);
  });
}