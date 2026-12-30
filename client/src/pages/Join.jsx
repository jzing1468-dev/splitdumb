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
    <div className="auth-card-wrap">
      <div className="card auth-card">
        {effectiveStatus === 'valid' && (
          <>
            <div className="auth-card-icon"><span className="icon-badge is-brand" style={{ margin: 0 }}><BrandMarkIcon size={26} /></span></div>
            <h2 className="auth-card-title">{t('join.invitedTitle')}</h2>
            <p className="auth-card-sub">{t('join.invitedSub')}</p>
            {errorMsg && <div className="error" style={{ marginBottom: 12 }}>{errorMsg}</div>}
            <div className="auth-card-actions">
              <button type="button" className="btn btn-primary" onClick={handleOpen} disabled={opening}>
                {opening ? t('join.opening') : t('join.openBtn')}
              </button>
            </div>
          </>
        )}

        {effectiveStatus === 'archived' && (
          <>
            <div className="auth-card-icon"><span className="icon-badge is-round is-amber" style={{ margin: 0 }}><ArchiveIcon size={22} /></span></div>
            <h2 className="auth-card-title">{t('join.archivedTitle')}</h2>
            <p className="auth-card-sub">{t('join.archivedSub')}</p>
            <div className="auth-card-actions">
              <Link to="/splitdumb/" className="btn btn-secondary">{t('common.backHome')}</Link>
            </div>
          </>
        )}

        {effectiveStatus === 'invalid' && (
          <>
            <div className="auth-card-icon"><span className="icon-badge is-round is-slate" style={{ margin: 0 }}><LinkIcon size={22} /></span></div>
            <h2 className="auth-card-title">{t('join.invalidTitle')}</h2>
            <p className="auth-card-sub">{t('join.invalidSub')}</p>
            <div className="auth-card-actions">
              <Link to="/splitdumb/" className="btn btn-secondary">{t('common.backHome')}</Link>
            </div>
          </>
        )}

        {effectiveStatus === 'error' && (
          <>
            <div className="auth-card-icon"><span className="icon-badge is-round is-amber" style={{ margin: 0 }}><AlertTriangleIcon size={22} /></span></div>
            <h2 className="auth-card-title">{t('join.errorTitle')}</h2>
            <p className="auth-card-sub">{errorMsg}</p>
            <div className="auth-card-actions">
              <Link to="/splitdumb/" className="btn btn-secondary">{t('common.backHome')}</Link>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

export default Join;
