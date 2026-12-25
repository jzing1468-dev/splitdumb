'use strict';
const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');

const DEFAULT_PYTHON_BIN = '/home/jzing/.venvs/splitdumb-ocr/bin/python';
const DEFAULT_SCRIPT_PATH = path.join(__dirname, 'ocr', 'extract_members.py');
const ALLOWED_OCR_MODES = new Set(['auto', 'wechat', 'list', 'text']);
const MAX_OCR_QUEUE = 3;

let activeWorkers = 0;
const waiters = [];
let extractorOverride = null;

function makeOcrError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

function getConfig() {
  return {
    pythonBin: process.env.OCR_PYTHON_BIN || DEFAULT_PYTHON_BIN,
    scriptPath: process.env.OCR_SCRIPT_PATH || DEFAULT_SCRIPT_PATH,
    timeoutMs: Math.max(1000, Number(process.env.OCR_TIMEOUT_MS) || 20000),
    threads: Math.max(1, Math.min(8, Number(process.env.OCR_THREADS) || 4)),
  };
}

function normalizeResult(raw) {
  const members = Array.isArray(raw?.members)
    ? raw.members
        .map((m) => ({
          name: typeof m?.name === 'string' ? m.name.trim() : '',
          confidence: Number.isFinite(Number(m?.confidence)) ? Number(m.confidence) : null,
        }))
        .filter((m) => m.name.length > 0)
    : [];
  const expectedCount =
    Number.isInteger(raw?.expected_count) && raw.expected_count >= 0 ? raw.expected_count : null;
  const headerText = typeof raw?.header_text === 'string' ? raw.header_text : '';
  const detectedLayout = typeof raw?.detected_layout === 'string' ? raw.detected_layout : 'text_list';
  const warnings = Array.isArray(raw?.warnings)
    ? raw.warnings.filter((w) => typeof w === 'string')
    : [];
  const elapsedMs = Number.isFinite(Number(raw?.elapsed_ms)) ? Number(raw.elapsed_ms) : null;
  return {
    members,
    expected_count: expectedCount,
    header_text: headerText,
    detected_layout: detectedLayout,
    warnings,
    elapsed_ms: elapsedMs,
  };
}

function runWorker(filePath, mode = 'auto') {
  if (extractorOverride) {
    return Promise.resolve().then(() => extractorOverride(filePath, mode)).then(normalizeResult);
  }
  const { pythonBin, scriptPath, timeoutMs, threads } = getConfig();
  if (!fs.existsSync(pythonBin) || !fs.existsSync(scriptPath)) {
    return Promise.reject(makeOcrError('OCR_UNAVAILABLE', 'Local OCR runtime is not available'));
  }

  return new Promise((resolve, reject) => {
    const env = {
      ...process.env,
      OMP_NUM_THREADS: String(threads),
      OPENBLAS_NUM_THREADS: String(threads),
      MKL_NUM_THREADS: String(threads),
      OCR_THREADS: String(threads),
    };
    execFile(
      pythonBin,
      [scriptPath, filePath, '--mode', mode],
      { timeout: timeoutMs, maxBuffer: 2 * 1024 * 1024, env },
      (err, stdout, stderr) => {
        if (err) {
          if (err.killed || err.code === 'ETIMEDOUT') {
            return reject(makeOcrError('OCR_TIMEOUT', 'Screenshot extraction timed out'));
          }
          if (err.code === 3) {
            let msg = 'Invalid image file';
            try {
              const parsed = JSON.parse(String(stderr || '').trim());
              if (parsed?.error) msg = parsed.error;
            } catch {}
            return reject(makeOcrError('OCR_INVALID_IMAGE', msg));
          }
          return reject(makeOcrError('OCR_FAILED', 'Failed to extract members from screenshot'));
        }
        try {
          const parsed = JSON.parse(String(stdout || '').trim());
          return resolve(normalizeResult(parsed));
        } catch {
          return reject(makeOcrError('OCR_FAILED', 'Invalid OCR output'));
        }
      }
    );
  });
}

function pumpQueue() {
  if (activeWorkers >= 1 || waiters.length === 0) return;
  const next = waiters.shift();
  activeWorkers += 1;
  runWorker(next.filePath, next.mode)
    .then(next.resolve, next.reject)
    .finally(() => {
      activeWorkers -= 1;
      pumpQueue();
    });
}

function extractMembersFromImage(filePath, opts = {}) {
  const mode = String(opts?.mode || 'auto').trim().toLowerCase();
  if (!ALLOWED_OCR_MODES.has(mode)) {
    return Promise.reject(makeOcrError('OCR_INVALID_MODE', 'Invalid OCR mode'));
  }
  if (activeWorkers >= 1 && waiters.length >= MAX_OCR_QUEUE) {
    return Promise.reject(makeOcrError('OCR_BUSY', 'OCR is busy, please try again in a moment'));
  }
  return new Promise((resolve, reject) => {
    waiters.push({ filePath, mode, resolve, reject });
    pumpQueue();
  });
}

function _setExtractorOverride(fn) {
  extractorOverride = typeof fn === 'function' ? fn : null;
}

module.exports = {
  ALLOWED_OCR_MODES,
  extractMembersFromImage,
  _setExtractorOverride,
};
