// Browser regressions for tall-receipt image compression (#2) and /auth/me logout cache race (#3).
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import App from '../../client/src/App';
import { api, invalidateMeCache, compressImageForUpload } from '../../client/src/api';
import '../src/styles.css';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const host = document.getElementById('test-root');
const originalFetch = window.fetch;
const results = [];
const assert = (ok, message) => { if (!ok) throw new Error(message); };

async function makeNoisyPng(width, height, name) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  // Paint repeating noisy stripes so PNG exceeds 250 KB even at moderate size
  const tileH = Math.min(height, 256);
  const img = ctx.createImageData(width, tileH);
  const data = img.data;
  let seed = 123456789;
  for (let i = 0; i < data.length; i += 4) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    data[i] = seed & 255;
    data[i + 1] = (seed >>> 8) & 255;
    data[i + 2] = (seed >>> 16) & 255;
    data[i + 3] = 255;
  }
  for (let y = 0; y < height; y += tileH) {
    ctx.putImageData(img, 0, y);
  }
  const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
  canvas.width = 0;
  canvas.height = 0;
  return new File([blob], name, { type: 'image/png' });
}

async function test(name, fn) {
  try {
    await fn();
    results.push({ name, passed: true });
  } catch (error) {
    results.push({ name, passed: false, error: error.message });
  } finally {
    window.fetch = originalFetch;
    invalidateMeCache();
    window.history.replaceState(null, '', '/');
  }
}

await test('compressImageForUpload downscales 4:3 photo to 1920x1440 WebP/JPEG with valid bytes', async () => {
  const file = await makeNoisyPng(3000, 2250, 'camera.png');
  assert(file.size > 250 * 1024, `Expected >250KB PNG, got ${file.size}`);
  const out = await compressImageForUpload(file);
  assert(out !== file, 'Expected large 4:3 photo to be compressed');
  assert(out.size < file.size, `Expected smaller file: ${out.size} vs ${file.size}`);
  assert(out.type === 'image/webp' || out.type === 'image/jpeg', `Unexpected mime: ${out.type}`);
  const bm = await createImageBitmap(out);
  assert(bm.width === 1920 && bm.height === 1440, `Expected 1920x1440, got ${bm.width}x${bm.height}`);
  bm.close();
  if (out.type === 'image/webp') {
    const head = new Uint8Array(await out.slice(0, 12).arrayBuffer());
    const ascii = String.fromCharCode(...head);
    assert(ascii.startsWith('RIFF') && ascii.slice(8, 12) === 'WEBP', 'Invalid WebP magic bytes');
  }
});

await test('compressImageForUpload keeps tall stitched receipt readable (>=1000px wide)', async () => {
  const file = await makeNoisyPng(1170, 9000, 'stitched.png');
  assert(file.size > 250 * 1024, `Expected >250KB tall PNG, got ${file.size}`);
  const out = await compressImageForUpload(file);
  assert(out !== file, 'Expected tall receipt to be compressed');
  const bm = await createImageBitmap(out);
  assert(bm.width >= 1000 && bm.height === 8192, `Expected readable ~1065x8192, got ${bm.width}x${bm.height}`);
  bm.close();
});

await test('compressImageForUpload leaves extreme ultra-tall strip untouched', async () => {
  const file = await makeNoisyPng(1000, 16000, 'ultralong.png');
  assert(file.size > 250 * 1024, `Expected >250KB ultra-tall PNG, got ${file.size}`);
  const out = await compressImageForUpload(file);
  assert(out === file, 'Ultra-tall strip should bypass compression to stay readable');
});

await test('compressImageForUpload skips PDFs and small PNGs untouched', async () => {
  const pdf = new File([new Uint8Array(400 * 1024)], 'invoice.pdf', { type: 'application/pdf' });
  const smallPng = new File([new Uint8Array(16 * 1024)], 'tiny.png', { type: 'image/png' });
  assert((await compressImageForUpload(pdf)) === pdf, 'PDF must be untouched');
  assert((await compressImageForUpload(smallPng)) === smallPng, 'Small PNG must be untouched');
});

await test('invalidateMeCache epoch guard prevents stale /auth/me from repopulating cache', async () => {
  let resolveStale;
  let calls = 0;
  window.fetch = async (url) => {
    if (String(url).endsWith('/auth/me')) {
      calls += 1;
      if (calls === 1) {
        return new Promise(resolve => {
          resolveStale = () => resolve(new Response(JSON.stringify({ username: 'admin', role: 'admin' }), {
            status: 200, headers: { 'content-type': 'application/json' },
          }));
        });
      }
      return new Response(JSON.stringify({ error: 'Authentication required' }), {
        status: 401, headers: { 'content-type': 'application/json' },
      });
    }
    throw new Error(`Unexpected fetch: ${url}`);
  };

  const p1 = api.me({ force: true });
  invalidateMeCache();
  resolveStale();
  await p1;

  let rejected = false;
  try {
    await api.me();
  } catch (err) {
    rejected = err.status === 401;
  }
  assert(calls === 2, `Expected fresh /auth/me after invalidation, got ${calls} calls`);
  assert(rejected, 'Expected 401 after stale pre-logout response was discarded');
});

await test('navigating to /splitdumb/logout skips /auth/me and settles logged out', async () => {
  localStorage.setItem('splitdumb_lang', 'en');
  localStorage.removeItem('splitdumb_groups');
  let loggedOut = false;
  let resolveLogout;
  let meCallsDuringLogout = 0;
  let onLogoutRoute = false;

  window.fetch = async (url, options = {}) => {
    const pathname = new URL(url, location.origin).pathname;
    if (pathname.endsWith('/auth/me')) {
      if (onLogoutRoute) meCallsDuringLogout += 1;
      if (!loggedOut) {
        return new Response(JSON.stringify({ username: 'admin', role: 'admin' }), {
          status: 200, headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ error: 'Authentication required' }), {
        status: 401, headers: { 'content-type': 'application/json' },
      });
    }
    if (pathname.endsWith('/auth/logout') && options.method === 'POST') {
      return new Promise(resolve => {
        resolveLogout = () => {
          loggedOut = true;
          resolve(new Response(JSON.stringify({ ok: true }), {
            status: 200, headers: { 'content-type': 'application/json' },
          }));
        };
      });
    }
    return new Response(JSON.stringify({ results: {} }), {
      status: 200, headers: { 'content-type': 'application/json' },
    });
  };

  window.history.replaceState(null, '', '/splitdumb/');
  const root = createRoot(host);
  try {
    await act(async () => { root.render(<App />); });
    await act(async () => { await new Promise(r => setTimeout(r, 30)); });
    const logoutLink = [...host.querySelectorAll('a')].find(a => a.getAttribute('href') === '/splitdumb/logout');
    assert(logoutLink, 'Expected Log out link while logged in');

    onLogoutRoute = true;
    await act(async () => { logoutLink.click(); });
    await act(async () => { await new Promise(r => setTimeout(r, 30)); });
    assert(meCallsDuringLogout === 0, `Expected 0 /auth/me calls on /splitdumb/logout, got ${meCallsDuringLogout}`);
    assert(typeof resolveLogout === 'function', 'Expected POST /auth/logout to be in flight');

    onLogoutRoute = false;
    await act(async () => { resolveLogout(); });
    await act(async () => { await new Promise(r => setTimeout(r, 50)); });

    assert(location.pathname === '/splitdumb/', `Expected redirect to /splitdumb/, got ${location.pathname}`);
    const adminLink = [...host.querySelectorAll('a')].find(a => a.getAttribute('href') === '/splitdumb/admin');
    const loginLink = [...host.querySelectorAll('a')].find(a => a.textContent.trim() === 'Admin login');
    assert(!adminLink, 'Admin nav link must be hidden after logout');
    assert(loginLink, 'Admin login link must be shown after logout');
  } finally {
    await act(async () => { root.unmount(); });
  }
});

window.tier12RegressionResults = results;
document.getElementById('results').textContent = JSON.stringify(results, null, 2);
document.title = results.every(r => r.passed) ? 'PASS tier12 regressions' : 'FAIL tier12 regressions';
