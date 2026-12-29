import { useState, useEffect } from 'react';
import { useParams, useNavigate, Link } from 'react-router-dom';
import { api } from '../api';
import { useI18n, BrandMarkIcon, ArchiveIcon, LinkIcon, AlertTriangleIcon } from '@splitdumb/ui';

function Join() {
  const { t } = useI18n();
  const { token } = useParams();
  const navigate = useNavigate();
  const [checkedToken, setCheckedToken] = useState(null);
  const [status, setStatus] = useState('checking'); // 'checking' | 'valid' | 'archived' | 'invalid' | 'error'
  const [opening, setOpening] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  useEffect(() => {
    let cancelled = false;
    api.getInviteStatus(token)
      .then(() => {
        if (!cancelled) {
          setErrorMsg('');
          setStatus('valid');
          setCheckedToken(token);
        }
      })
      .catch((err) => {
        if (cancelled) return;
        if (err.status === 410 || err.body?.reason === 'archived') {
          setStatus('archived');
        } else if (err.status === 404 || err.body?.reason === 'invalid') {
          setStatus('invalid');
        } else {
          setErrorMsg(err.message || t('join.errorTitle'));
          setStatus('error');
        }
        setCheckedToken(token);
      });
    return () => { cancelled = true; };
  }, [token, t]);

  const effectiveStatus = checkedToken === token ? status : 'checking';

  const handleOpen = async () => {
    if (opening) return;
    setOpening(true);
    setErrorMsg('');
    try {
      const res = await api.redeemInvite(token);
      navigate(`/splitdumb/group/${res.code}`, { replace: true });
    } catch (err) {
      if (err.status === 410 || err.body?.reason === 'archived') {
        setStatus('archived');
      } else if (err.status === 404 || err.body?.reason === 'invalid') {
        setStatus('invalid');
      } else {
        setErrorMsg(err.message || t('join.errorTitle'));
      }
      setOpening(false);
    }
  };

  if (effectiveStatus === 'checking') {
    return <div className="loading"><div className="spinner" /><p>{t('join.checking')}</p></div>;
  }

  return (
    <div style={{ maxWidth: 420, margin: '36px auto', padding: '0 16px' }}>
      <div className="card" style={{ textAlign: 'center', padding: '28px 22px' }}>
        {effectiveStatus === 'valid' && (
          <>
            <div className="icon-badge is-brand"><BrandMarkIcon size={26} /></div>
            <h2 style={{ margin: '0 0 8px', fontSize: '1.15rem' }}>{t('join.invitedTitle')}</h2>
            <p style={{ color: 'var(--text-dim)', fontSize: '0.88rem', margin: '0 0 20px', lineHeight: 1.5 }}>
              {t('join.invitedSub')}
            </p>
            {errorMsg && <div className="error" style={{ marginBottom: 12 }}>{errorMsg}</div>}
            <button type="button" className="btn btn-primary" onClick={handleOpen} disabled={opening}>
              {opening ? t('join.opening') : t('join.openBtn')}
            </button>
          </>
        )}

        {effectiveStatus === 'archived' && (
          <>
            <div className="icon-badge is-round is-amber"><ArchiveIcon size={22} /></div>
            <h2 style={{ margin: '0 0 8px', fontSize: '1.15rem' }}>{t('join.archivedTitle')}</h2>
            <p style={{ color: 'var(--text-dim)', fontSize: '0.88rem', margin: '0 0 20px', lineHeight: 1.5 }}>
              {t('join.archivedSub')}
            </p>
            <Link to="/splitdumb/" className="btn btn-secondary">{t('common.backHome')}</Link>
          </>
        )}

        {effectiveStatus === 'invalid' && (
          <>
            <div className="icon-badge is-round is-slate"><LinkIcon size={22} /></div>
            <h2 style={{ margin: '0 0 8px', fontSize: '1.15rem' }}>{t('join.invalidTitle')}</h2>
            <p style={{ color: 'var(--text-dim)', fontSize: '0.88rem', margin: '0 0 20px', lineHeight: 1.5 }}>
              {t('join.invalidSub')}
            </p>
            <Link to="/splitdumb/" className="btn btn-secondary">{t('common.backHome')}</Link>
          </>
        )}

        {effectiveStatus === 'error' && (
          <>
            <div className="icon-badge is-round is-amber"><AlertTriangleIcon size={22} /></div>
            <h2 style={{ margin: '0 0 8px', fontSize: '1.15rem' }}>{t('join.errorTitle')}</h2>
            <p style={{ color: 'var(--text-dim)', fontSize: '0.88rem', margin: '0 0 20px' }}>{errorMsg}</p>
            <Link to="/splitdumb/" className="btn btn-secondary">{t('common.backHome')}</Link>
          </>
        )}
      </div>
    </div>
  );
}

export default Join;
