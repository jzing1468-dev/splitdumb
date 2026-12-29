import { useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { api, API_BASE } from '../api';
import { useI18n, FileTextIcon, CloseIcon, ExternalLinkIcon } from '@splitdumb/ui';

function AttachmentManager({ code, expenseId, readOnly = false }) {
  const { t } = useI18n();
  const [attachments, setAttachments] = useState([]);
  const [uploading, setUploading] = useState(false);
  const [previewAtt, setPreviewAtt] = useState(null);

  useEffect(() => {
    if (!expenseId) return;
    let cancelled = false;
    api.getAttachments(code, expenseId)
      .then((list) => { if (!cancelled) setAttachments(list); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [code, expenseId]);

  useEffect(() => {
    if (!previewAtt) return;
    const onKeyDown = (e) => {
      if (e.key === 'Escape') setPreviewAtt(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [previewAtt]);

  const handleUpload = async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    setUploading(true);
    try {
      const att = await api.uploadAttachment(code, expenseId, file);
      setAttachments(prev => [...prev, att]);
    } catch (err) {
      alert('Upload failed: ' + err.message);
    } finally {
      setUploading(false);
      e.target.value = '';
    }
  };

  const handleDelete = async (e, id) => {
    e.stopPropagation();
    try {
      await api.deleteAttachment(code, id);
      setAttachments(prev => prev.filter(a => a.id !== id));
      setPreviewAtt(prev => (prev && prev.id === id ? null : prev));
    } catch (err) {
      alert('Delete failed: ' + err.message);
    }
  };

  const fileUrlFor = (att) => `${API_BASE}/groups/${code}/attachments/${att.id}/file`;

  return (
    <div onClick={(e) => e.stopPropagation()}>
      {attachments.length > 0 && (
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginBottom: readOnly ? 4 : 8, marginTop: readOnly ? 6 : 0 }}>
          {attachments.map(att => {
            const url = fileUrlFor(att);
            const isImage = att.mimetype?.startsWith('image/');
            return (
              <div key={att.id} style={{ position: 'relative', width: 76 }}>
                {isImage ? (
                  <button
                    type="button"
                    onClick={(e) => { e.stopPropagation(); setPreviewAtt(att); }}
                    title={`View ${att.filename}`}
                    style={{
                      padding: 0, border: 'none', background: 'transparent', cursor: 'pointer',
                      display: 'block', width: 76, textAlign: 'center', color: 'inherit',
                    }}
                  >
                    <img
                      src={url}
                      alt={att.filename}
                      style={{
                        width: 76, height: 76, objectFit: 'cover', display: 'block',
                        borderRadius: 'var(--radius-sm)', border: '1px solid var(--border)',
                      }}
                    />
                    <div style={{
                      fontSize: '0.62rem', textAlign: 'center', marginTop: 3,
                      overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                      color: 'var(--text-dim)',
                    }}>
                      {att.filename}
                    </div>
                  </button>
                ) : (
                  <a
                    href={url}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={(e) => e.stopPropagation()}
                    title={`Open ${att.filename}`}
                    style={{
                      display: 'block', width: 76, textDecoration: 'none', color: 'inherit', textAlign: 'center',
                    }}
                  >
                    <div style={{
                      width: 76, height: 76, display: 'flex', alignItems: 'center', justifyContent: 'center',
                      background: 'var(--surface2)', borderRadius: 'var(--radius-sm)', border: '1px solid var(--border)',
                      fontSize: '1.5rem', color: 'var(--text-muted)',
                    }}>
                      <FileTextIcon size={24} />
                    </div>
                    <div style={{
                      fontSize: '0.62rem', textAlign: 'center', marginTop: 3,
                      overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                      color: 'var(--text-dim)',
                    }}>
                      {att.filename}
                    </div>
                  </a>
                )}
                {!readOnly && (
                  <button
                    type="button"
                    onClick={(e) => handleDelete(e, att.id)}
                    style={{
                      position: 'absolute', top: -5, right: -5, width: 20, height: 20, borderRadius: '50%',
                      background: 'var(--red)', color: '#fff', border: 'none', fontSize: '0.65rem',
                      cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center',
                    }}
                    title="Remove attachment"
                    aria-label="Remove attachment"
                  >
                    <CloseIcon size={11} />
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}
      {!readOnly && (
        <label style={{ cursor: 'pointer', display: 'inline-block' }}>
          <span className="btn btn-ghost btn-xs">{uploading ? t('att.uploading') : t('att.upload')}</span>
          <input type="file" accept="image/*,.pdf" onChange={handleUpload} style={{ display: 'none' }} disabled={uploading} />
        </label>
      )}
      {previewAtt && createPortal(
        <div
          role="dialog"
          aria-modal="true"
          aria-label={previewAtt.filename}
          onClick={() => setPreviewAtt(null)}
          style={{
            position: 'fixed', inset: 0, zIndex: 2000,
            background: 'rgba(0, 0, 0, 0.85)',
            display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
            padding: 16,
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 12,
              maxWidth: '94vw', maxHeight: '92vh',
            }}
          >
            <div style={{
              width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'space-between',
              gap: 12, color: '#fff', fontSize: '0.88rem',
            }}>
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontWeight: 500 }}>
                {previewAtt.filename}
              </span>
              <div style={{ display: 'flex', gap: 8, flexShrink: 0 }}>
                <a
                  href={fileUrlFor(previewAtt)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="btn btn-secondary btn-xs"
                  style={{ width: 'auto', textDecoration: 'none' }}
                >
                  <span>{t('att.openFull')}</span>
                  <ExternalLinkIcon size={12} />
                </a>
                <button
                  type="button"
                  className="btn btn-secondary btn-xs"
                  style={{ width: 'auto' }}
                  onClick={() => setPreviewAtt(null)}
                >
                  <CloseIcon size={12} />
                  <span>{t('common.close')}</span>
                </button>
              </div>
            </div>
            <img
              src={fileUrlFor(previewAtt)}
              alt={previewAtt.filename}
              style={{
                maxWidth: '92vw', maxHeight: '80vh', objectFit: 'contain',
                borderRadius: 'var(--radius-sm)', background: '#111',
              }}
            />
          </div>
        </div>,
        document.body
      )}
    </div>
  );
}

export default AttachmentManager;
