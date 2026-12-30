import { useState, useEffect, useRef, useMemo } from 'react';
import { CloseIcon } from './Icons';
import { useI18n } from './i18n';

const MAX_GROUP_MEMBERS = 100;
const ACCEPTED_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const LOW_CONF_THRESHOLD = 0.85;

let nextRowSeq = 1;
function makeRow(name, { selected = true, confidence = null } = {}) {
  return { id: `imp-${nextRowSeq++}`, name, selected, confidence };
}

function parsePastedNames(raw) {
  return String(raw || '')
    .split(/[\r\n,，、;；]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function layoutLabelKey(layout) {
  if (layout === 'wechat_grid') return 'import.layoutWechat';
  if (layout === 'member_list') return 'import.layoutList';
  if (layout === 'text_list') return 'import.layoutText';
  return null;
}

function ImportMembersModal({ members = [], adapter, onClose, onImported }) {
  const { t } = useI18n();
  const canOcr = typeof adapter?.extractMembersFromImage === 'function';
  const [mode, setMode] = useState(canOcr ? 'screenshot' : 'paste');
  const [ocrMode, setOcrMode] = useState('auto');
  const [rows, setRows] = useState([]);
  const [pasteText, setPasteText] = useState('');
  const [extracting, setExtracting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState('');
  const [statusInfo, setStatusInfo] = useState(null); // { count, expected, layout, appendedAdded, total }
  const fileInputRef = useRef(null);

  const busy = extracting || saving;

  const existingKeys = useMemo(
    () => new Set((members || []).map((m) => String(m.name || '').trim().toLowerCase())),
    [members]
  );

  useEffect(() => {
    const onKeyDown = (e) => {
      if (e.key === 'Escape' && !busy) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [busy, onClose]);

  const appendCandidates = (candidates, { replace = false, dedupeAgainstExistingRows = false } = {}) => {
    const nextRows = candidates.map((c) => {
      const trimmed = String(c.name || '').trim().slice(0, 30);
      const alreadyExists = existingKeys.has(trimmed.toLowerCase());
      return makeRow(trimmed, {
        selected: trimmed.length > 0 && !alreadyExists,
        confidence: c.confidence ?? null,
      });
    });

    if (replace) {
      setRows(nextRows);
      return { added: nextRows.length, total: nextRows.length };
    }

    const currentKeys = new Set(
      rows.map((r) => r.name.trim().toLowerCase()).filter(Boolean)
    );
    const filtered = dedupeAgainstExistingRows
      ? nextRows.filter((r) => {
          const key = r.name.trim().toLowerCase();
          if (!key || currentKeys.has(key)) return false;
          currentKeys.add(key);
          return true;
        })
      : nextRows;
    const total = rows.length + filtered.length;
    setRows((prev) => [...prev, ...filtered]);
    return { added: filtered.length, total };
  };

  const handleImageFile = async (file) => {
    if (!file || !canOcr || busy) return;
    if (!ACCEPTED_TYPES.has(file.type)) {
      setError(t('import.invalidType'));
      return;
    }
    setError('');
    setStatusInfo(null);
    setExtracting(true);
    try {
      const res = await adapter.extractMembersFromImage(file, ocrMode);
      const found = Array.isArray(res?.members) ? res.members : [];
      const isAppend = rows.length > 0;
      const { added, total } = appendCandidates(found, {
        replace: !isAppend,
        dedupeAgainstExistingRows: isAppend,
      });
      setStatusInfo({
        count: found.length,
        expected: Number.isInteger(res?.expected_count) ? res.expected_count : null,
        layout: typeof res?.detected_layout === 'string' ? res.detected_layout : null,
        appendedAdded: isAppend ? added : null,
        total,
      });
    } catch (err) {
      setError(err?.message || t('common.loadFailed'));
    } finally {
      setExtracting(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handlePaste = (e) => {
    if (!canOcr || mode !== 'screenshot' || busy) return;
    const items = e.clipboardData?.items;
    if (!items) return;
    for (const item of items) {
      if (item.type && item.type.startsWith('image/')) {
        const file = item.getAsFile();
        if (file) {
          e.preventDefault();
          handleImageFile(file);
          return;
        }
      }
    }
  };

  const handleParsePaste = () => {
    const parsed = parsePastedNames(pasteText);
    if (parsed.length === 0) return;
    setError('');
    setStatusInfo(null);
    appendCandidates(parsed.map((name) => ({ name, confidence: null })), {
      replace: rows.length === 0,
      dedupeAgainstExistingRows: rows.length > 0,
    });
    setPasteText('');
  };

  const updateRow = (id, patch) => {
    setRows((prev) => prev.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  };

  const removeRow = (id) => {
    setRows((prev) => prev.filter((r) => r.id !== id));
  };

  const rowAnalysis = useMemo(() => {
    const seenChecked = new Set();
    const metaById = new Map();
    const validNewNames = [];
    let blankCheckedCount = 0;

    for (const row of rows) {
      const trimmed = row.name.trim();
      const key = trimmed.toLowerCase();
      const isExisting = trimmed.length > 0 && existingKeys.has(key);
      let isDuplicate = false;
      if (row.selected) {
        if (!trimmed) {
          blankCheckedCount += 1;
        } else if (!isExisting) {
          if (seenChecked.has(key)) {
            isDuplicate = true;
          } else {
            seenChecked.add(key);
            validNewNames.push(trimmed);
          }
        }
      }
      metaById.set(row.id, { trimmed, isExisting, isDuplicate });
    }
    return { metaById, validNewNames, blankCheckedCount };
  }, [rows, existingKeys]);

  const remainingSlots = Math.max(0, MAX_GROUP_MEMBERS - (members?.length || 0));
  const excessCount = Math.max(0, rowAnalysis.validNewNames.length - remainingSlots);
  const canSubmit =
    !busy &&
    rowAnalysis.validNewNames.length > 0 &&
    rowAnalysis.blankCheckedCount === 0 &&
    excessCount === 0;

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!canSubmit) return;
    setError('');
    setSaving(true);
    try {
      if (typeof adapter?.addMembersBatch === 'function') {
        await adapter.addMembersBatch(rowAnalysis.validNewNames);
      } else if (typeof adapter?.addMember === 'function') {
        for (const name of rowAnalysis.validNewNames) {
          await adapter.addMember(name);
        }
      }
      if (onImported) onImported();
    } catch (err) {
      setError(err?.message || t('common.actionFailed'));
    } finally {
      setSaving(false);
    }
  };

  let statusText = '';
  let statusTone = 'ok';
  const detectedLayoutKey = layoutLabelKey(statusInfo?.layout);
  if (statusInfo) {
    if (statusInfo.count === 0) {
      statusText = t('import.noMembersWarning');
      statusTone = 'warn';
    } else if (statusInfo.appendedAdded !== null) {
      statusText = t('import.appendedSummary', {
        added: statusInfo.appendedAdded,
        total: statusInfo.total,
      });
      statusTone = statusInfo.appendedAdded > 0 ? 'ok' : 'warn';
    } else if (statusInfo.expected !== null && statusInfo.count !== statusInfo.expected) {
      statusText = t('import.foundMismatch', {
        count: statusInfo.count,
        expected: statusInfo.expected,
      });
      statusTone = 'warn';
    } else if (statusInfo.expected !== null) {
      statusText = t('import.foundMatch', {
        count: statusInfo.count,
        expected: statusInfo.expected,
      });
      statusTone = 'ok';
    } else {
      statusText = t('import.foundSummary', { count: statusInfo.count });
      statusTone = 'ok';
    }
  }

  return (
    <div
      className="modal-backdrop"
      onClick={() => { if (!busy) onClose(); }}
      onPaste={handlePaste}
    >
      <div className="modal" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 520 }}>
        <div className="modal-header">
          <h2 className="modal-title">{t('import.title')}</h2>
          <button
            type="button"
            className="modal-close"
            onClick={onClose}
            disabled={busy}
            aria-label={t('common.close')}
          >
            <CloseIcon size={16} />
          </button>
        </div>

        {canOcr && (
          <div className="import-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'screenshot'}
              className={`import-tab ${mode === 'screenshot' ? 'active' : ''}`}
              onClick={() => setMode('screenshot')}
              disabled={busy}
            >
              {t('import.tabScreenshot')}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'paste'}
              className={`import-tab ${mode === 'paste' ? 'active' : ''}`}
              onClick={() => setMode('paste')}
              disabled={busy}
            >
              {t('import.tabPaste')}
            </button>
          </div>
        )}

        {mode === 'screenshot' && canOcr && (
          <div style={{ marginBottom: 14 }}>
            <div className="import-mode-row">
              <label className="import-mode-label" htmlFor="import-ocr-mode">
                {t('import.modeLabel')}
              </label>
              <select
                id="import-ocr-mode"
                className="form-input import-mode-select"
                value={ocrMode}
                onChange={(e) => setOcrMode(e.target.value)}
                disabled={busy}
              >
                <option value="auto">{t('import.modeAuto')}</option>
                <option value="wechat">{t('import.modeWechat')}</option>
                <option value="list">{t('import.modeList')}</option>
                <option value="text">{t('import.modeText')}</option>
              </select>
            </div>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/jpeg,image/png,image/webp"
              hidden
              onChange={(e) => handleImageFile(e.target.files?.[0])}
            />
            <div
              className={`import-dropzone ${dragging ? 'dragging' : ''} ${extracting ? 'busy' : ''}`}
              onDragOver={(e) => { e.preventDefault(); if (!busy) setDragging(true); }}
              onDragLeave={() => setDragging(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragging(false);
                const file = e.dataTransfer?.files?.[0];
                if (file) handleImageFile(file);
              }}
              onClick={() => { if (!busy) fileInputRef.current?.click(); }}
            >
              {extracting ? (
                <div className="import-extracting">
                  <div className="spinner" style={{ width: 22, height: 22, margin: '0 auto 8px' }} />
                  <div>{t('import.extracting')}</div>
                </div>
              ) : (
                <>
                  <div style={{ fontWeight: 600, fontSize: '0.9rem', marginBottom: 4 }}>
                    {rows.length > 0 ? t('import.appendAnother') : t('import.dropzoneTitle')}
                  </div>
                  <div style={{ fontSize: '0.76rem', color: 'var(--text-muted)', marginBottom: 10 }}>
                    {t('import.dropzoneHint')}
                  </div>
                  <button
                    type="button"
                    className="btn btn-secondary btn-xs"
                    style={{ width: 'auto', padding: '6px 14px' }}
                    onClick={(e) => {
                      e.stopPropagation();
                      fileInputRef.current?.click();
                    }}
                  >
                    {t('import.chooseFile')}
                  </button>
                </>
              )}
            </div>
          </div>
        )}

        {mode === 'paste' && (
          <div style={{ marginBottom: 14 }}>
            <textarea
              className="form-input"
              rows={3}
              style={{ resize: 'vertical', fontSize: '0.86rem', marginBottom: 8 }}
              placeholder={t('import.pastePlaceholder')}
              value={pasteText}
              onChange={(e) => setPasteText(e.target.value)}
              disabled={busy}
            />
            <button
              type="button"
              className="btn btn-secondary btn-xs"
              style={{ width: 'auto', padding: '6px 14px' }}
              disabled={busy || !pasteText.trim()}
              onClick={handleParsePaste}
            >
              {t('import.parseBtn')}
            </button>
          </div>
        )}

        {statusText && (
          <div className={`import-status is-${statusTone}`} role="status">
            <span>{statusText}</span>
            {detectedLayoutKey && statusInfo?.count > 0 && (
              <span className="import-layout-tag">{t(detectedLayoutKey)}</span>
            )}
          </div>
        )}

        {error && (
          <div className="error" style={{ marginBottom: 12 }}>
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit}>
          {rows.length > 0 && (
            <>
              <div className="import-list-head">
                <span style={{ fontSize: '0.76rem', color: 'var(--text-muted)' }}>
                  {t('import.reviewHint')}
                </span>
                <button
                  type="button"
                  className="btn btn-ghost btn-xs"
                  style={{ width: 'auto', fontSize: '0.74rem' }}
                  disabled={busy}
                  onClick={() => { setRows([]); setStatusInfo(null); setError(''); }}
                >
                  {t('import.clearRows')}
                </button>
              </div>
              <div className="import-rows">
                {rows.map((row) => {
                  const meta = rowAnalysis.metaById.get(row.id) || {};
                  const isLowConf = row.confidence !== null && row.confidence < LOW_CONF_THRESHOLD;
                  return (
                    <div key={row.id} className={`import-row ${!row.selected ? 'is-unchecked' : ''}`}>
                      <input
                        type="checkbox"
                        checked={row.selected}
                        disabled={busy || meta.isExisting}
                        onChange={(e) => updateRow(row.id, { selected: e.target.checked })}
                        aria-label={`Select ${row.name || 'member'}`}
                      />
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <input
                          className="form-input import-row-input"
                          value={row.name}
                          maxLength={30}
                          placeholder={t('import.rowPlaceholder')}
                          disabled={busy}
                          onChange={(e) => {
                            const nextVal = e.target.value;
                            const nextExisting = existingKeys.has(nextVal.trim().toLowerCase());
                            updateRow(row.id, {
                              name: nextVal,
                              ...(nextExisting ? { selected: false } : {}),
                            });
                          }}
                        />
                        {(meta.isExisting || meta.isDuplicate || isLowConf) && (
                          <div className="import-badges">
                            {meta.isExisting && (
                              <span className="import-badge is-muted">{t('import.alreadyInGroup')}</span>
                            )}
                            {!meta.isExisting && meta.isDuplicate && (
                              <span className="import-badge is-warn">{t('import.duplicate')}</span>
                            )}
                            {!meta.isExisting && isLowConf && (
                              <span className="import-badge is-warn">{t('import.lowConf')}</span>
                            )}
                          </div>
                        )}
                      </div>
                      <button
                        type="button"
                        className="import-remove-btn"
                        disabled={busy}
                        onClick={() => removeRow(row.id)}
                      >
                        {t('import.removeRow')}
                      </button>
                    </div>
                  );
                })}
              </div>
            </>
          )}

          <div style={{ marginTop: 10, display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <button
              type="button"
              className="btn btn-ghost btn-xs"
              style={{ width: 'auto' }}
              disabled={busy}
              onClick={() => setRows((prev) => [...prev, makeRow('', { selected: true })])}
            >
              {t('import.addRow')}
            </button>
            {(excessCount > 0 || remainingSlots <= 15) && (
              <span style={{ fontSize: '0.75rem', color: excessCount > 0 ? 'var(--red)' : 'var(--text-muted)' }}>
                {excessCount > 0
                  ? t('import.overCap', { max: MAX_GROUP_MEMBERS, remaining: remainingSlots, excess: excessCount })
                  : t('import.slotsRemaining', { max: MAX_GROUP_MEMBERS, remaining: remainingSlots })}
              </span>
            )}
          </div>

          {rowAnalysis.blankCheckedCount > 0 && (
            <div className="error" style={{ marginTop: 8, marginBottom: 0 }}>
              {t('import.emptyChecked')}
            </div>
          )}

          <div style={{ marginTop: 14, display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
            <button
              type="button"
              className="btn btn-ghost"
              style={{ width: 'auto' }}
              onClick={onClose}
              disabled={busy}
            >
              {t('common.cancel')}
            </button>
            <button
              type="submit"
              className="btn btn-primary"
              style={{ width: 'auto', padding: '10px 18px' }}
              disabled={!canSubmit}
            >
              {saving
                ? t('import.submitting')
                : rowAnalysis.validNewNames.length === 1
                  ? t('import.submitOne')
                  : t('import.submitBtn', { count: rowAnalysis.validNewNames.length })}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

export default ImportMembersModal;
