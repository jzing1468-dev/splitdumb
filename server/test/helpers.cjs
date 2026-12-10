'use strict';
const { SignJWT } = require('jose');

async function makeSessionCookie(username, role, secret = process.env.AUTH_SECRET || 'test-auth-secret') {
  const token = await new SignJWT({ username, role })
    .setProtectedHeader({ alg: 'HS256' })
    .sign(new TextEncoder().encode(secret));
  return `johnzhong_session=${token}`;
}

async function makeAdminCookie(secret = process.env.AUTH_SECRET || 'test-auth-secret') {
  return makeSessionCookie('tester', 'admin', secret);
}

function extractCookiePair(setCookieHeader, name = 'splitdumb_access') {
  if (!setCookieHeader) return null;
  const first = Array.isArray(setCookieHeader) ? setCookieHeader[0] : setCookieHeader;
  const m = String(first).match(new RegExp(`(?:^|,\\s*)(${name}=[^;]+)`));
  return m ? m[1] : null;
}

async function redeemAs(baseUrl, inviteToken, existingCookie) {
  const res = await fetch(`${baseUrl}/api/v1/invite/${inviteToken}/redeem`, {
    method: 'POST',
    headers: existingCookie ? { cookie: existingCookie } : {},
  });
  const setCookie = res.headers.get('set-cookie');
  const cookie = extractCookiePair(setCookie, 'splitdumb_access');
  let json = null;
  try { json = await res.json(); } catch {}
  return { status: res.status, json, cookie, setCookie };
}

async function apiReq(baseUrl, method, url, { body, headers, cookie } = {}) {
  const res = await fetch(`${baseUrl}${url}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(cookie ? { cookie } : {}),
      ...headers,
    },
    body: body !== undefined ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, json, text, headers: res.headers };
}

module.exports = { makeSessionCookie, makeAdminCookie, extractCookiePair, redeemAs, apiReq };
