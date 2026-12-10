const crypto = require('crypto');
const { jwtVerify, SignJWT } = require('jose');

const AUTH_SECRET = process.env.AUTH_SECRET;
if (!AUTH_SECRET) throw new Error('AUTH_SECRET env var is required');
const SECRET = new TextEncoder().encode(AUTH_SECRET);
const ACCESS_SECRET = crypto.createHmac('sha256', AUTH_SECRET).update('splitdumb_access_v1').digest();

// Auth service URL — must be configured via AUTH_SERVICE env var
const AUTH_SERVICE = process.env.AUTH_SERVICE || 'https://auth.johnzhong.win';

// Auth service cookie name (configurable domain)
const COOKIE_NAME = 'johnzhong_session';
const ACCESS_COOKIE_NAME = 'splitdumb_access';
const MAX_ACCESS_GROUPS = 25;
const ACCESS_COOKIE_MAX_AGE = 180 * 24 * 60 * 60; // 180 days (15552000s)

function parseCookies(cookieHeader) {
  const cookies = {};
  if (!cookieHeader) return cookies;
  cookieHeader.split(';').forEach(c => {
    const [key, ...rest] = c.trim().split('=');
    if (key) cookies[key] = rest.join('=');
  });
  return cookies;
}

async function verifySession(token) {
  try {
    const { payload } = await jwtVerify(token, SECRET, { algorithms: ['HS256'] });
    return { username: payload.username, role: payload.role };
  } catch {
    return null;
  }
}

function isMaster(user) {
  return Boolean(user && user.role === 'admin');
}

function isAdminCapable(user) {
  return Boolean(user && (user.role === 'admin' || user.role === 'group_admin'));
}

async function getSessionUser(req) {
  const cookies = parseCookies(req.headers.cookie);
  const token = cookies[COOKIE_NAME];
  if (!token) return null;
  return verifySession(token);
}

async function getAdminSession(req) {
  const user = await getSessionUser(req);
  if (!isMaster(user)) return null;
  return user;
}

function sanitizeAccessMap(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = {};
  for (const [k, v] of Object.entries(raw)) {
    if (typeof k === 'string' && k.length > 0 && Number.isInteger(v) && v >= 1) {
      out[k] = v;
    }
  }
  return out;
}

function mergeGroupAccessMap(existingMap, groupId, accessVersion) {
  const clean = sanitizeAccessMap(existingMap);
  // Delete and re-insert so the newly redeemed group is moved to the most-recent end
  delete clean[groupId];
  clean[groupId] = accessVersion;
  const entries = Object.entries(clean);
  if (entries.length > MAX_ACCESS_GROUPS) {
    return Object.fromEntries(entries.slice(entries.length - MAX_ACCESS_GROUPS));
  }
  return clean;
}

async function signGroupAccessCookie(groupsMap) {
  const g = sanitizeAccessMap(groupsMap);
  return new SignJWT({ typ: 'group_access', g })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime('180d')
    .sign(ACCESS_SECRET);
}

async function verifyGroupAccessCookie(token) {
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, ACCESS_SECRET, { algorithms: ['HS256'] });
    if (payload?.typ !== 'group_access') return null;
    if (!payload.g || typeof payload.g !== 'object' || Array.isArray(payload.g)) return null;
    return sanitizeAccessMap(payload.g);
  } catch {
    return null;
  }
}

function buildAccessCookieHeader(req, token) {
  const isSecure = Boolean(
    req.secure ||
    req.headers['x-forwarded-proto'] === 'https' ||
    process.env.NODE_ENV === 'production'
  );
  const parts = [
    `${ACCESS_COOKIE_NAME}=${token}`,
    'HttpOnly',
    'SameSite=Lax',
    'Path=/',
    `Max-Age=${ACCESS_COOKIE_MAX_AGE}`,
  ];
  if (isSecure) parts.push('Secure');
  return parts.join('; ');
}

// Express middleware: require admin role (from shared cookie)
function requireAdmin(req, res, next) {
  const cookies = parseCookies(req.headers.cookie);
  const token = cookies[COOKIE_NAME];
  if (!token) {
    return res.status(401).json({ error: 'Authentication required', authUrl: `${AUTH_SERVICE}/login` });
  }
  verifySession(token).then(user => {
    if (!user) {
      return res.status(401).json({ error: 'Invalid or expired session', authUrl: `${AUTH_SERVICE}/login` });
    }
    if (user.role !== 'admin') {
      return res.status(403).json({ error: 'Admin access required' });
    }
    req.user = user;
    next();
  }).catch(() => {
    res.status(401).json({ error: 'Authentication required', authUrl: `${AUTH_SERVICE}/login` });
  });
}

// Express middleware: require admin (Master) or group_admin role (from shared cookie)
function requireAdminCapable(req, res, next) {
  const cookies = parseCookies(req.headers.cookie);
  const token = cookies[COOKIE_NAME];
  if (!token) {
    return res.status(401).json({ error: 'Authentication required', authUrl: `${AUTH_SERVICE}/login` });
  }
  verifySession(token).then(user => {
    if (!user) {
      return res.status(401).json({ error: 'Invalid or expired session', authUrl: `${AUTH_SERVICE}/login` });
    }
    if (!isAdminCapable(user)) {
      return res.status(403).json({ error: 'Admin access required' });
    }
    req.user = user;
    next();
  }).catch(() => {
    res.status(401).json({ error: 'Authentication required', authUrl: `${AUTH_SERVICE}/login` });
  });
}

// Express middleware: require any authenticated user
function requireAuth(req, res, next) {
  const cookies = parseCookies(req.headers.cookie);
  const token = cookies[COOKIE_NAME];
  if (!token) {
    return res.status(401).json({ error: 'Authentication required', authUrl: `${AUTH_SERVICE}/login` });
  }
  verifySession(token).then(user => {
    if (!user) {
      return res.status(401).json({ error: 'Invalid or expired session', authUrl: `${AUTH_SERVICE}/login` });
    }
    req.user = user;
    next();
  }).catch(() => {
    res.status(401).json({ error: 'Authentication required', authUrl: `${AUTH_SERVICE}/login` });
  });
}

module.exports = {
  COOKIE_NAME,
  ACCESS_COOKIE_NAME,
  SECRET,
  ACCESS_SECRET,
  AUTH_SERVICE,
  verifySession,
  getSessionUser,
  getAdminSession,
  isMaster,
  isAdminCapable,
  mergeGroupAccessMap,
  signGroupAccessCookie,
  verifyGroupAccessCookie,
  buildAccessCookieHeader,
  parseCookies,
  requireAdmin,
  requireAdminCapable,
  requireAuth,
};