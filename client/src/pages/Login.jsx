import { useState, useEffect } from 'react';
import { Link } from 'react-router-dom';
import { api, AUTH_SERVICE } from '../api';
import { useI18n, CheckIcon, LockIcon } from '@splitdumb/ui';

function Login() {
  const { t } = useI18n();
  const [authUser, setAuthUser] = useState(null);
  const [checking, setChecking] = useState(true);

  useEffect(() => {
    api.me().then(user => {
      setAuthUser(user);
    }).catch(() => {
      setAuthUser(null);
    }).finally(() => setChecking(false));
  }, []);

  if (checking) {
    return <div className="loading"><div className="spinner" /><p>{t('login.checking')}</p></div>;
  }

  if (authUser) {
    const canAdmin = authUser.role === 'admin' || authUser.role === 'group_admin';
    const roleLabel = t(`role.${authUser.role}`) || authUser.role;
    return (
      <div className="auth-card-wrap">
        <div className="card auth-card">
          <div className="auth-card-icon"><span className="icon-badge is-round is-green" style={{ margin: 0 }}><CheckIcon size={22} /></span></div>
          <h2 className="auth-card-title">{t('login.signedInAs', { username: authUser.username })}</h2>
          <p className="auth-card-sub">{t('login.role', { role: roleLabel })}</p>
          <div className="auth-card-actions">
            {canAdmin && (
              <Link to="/splitdumb/admin" className="btn btn-primary">{t('login.openAdmin')}</Link>
            )}
            <Link to="/splitdumb/" className="btn btn-secondary">{t('common.backHome')}</Link>
          </div>
        </div>
      </div>
    );
  }

  const authUrl = `${AUTH_SERVICE}/login?from=${encodeURIComponent(window.location.origin + '/splitdumb/admin')}`;
  return (
    <div className="auth-card-wrap">
      <div className="card auth-card">
        <div className="auth-card-icon"><span className="icon-badge is-round is-slate" style={{ margin: 0 }}><LockIcon size={22} /></span></div>
        <h2 className="auth-card-title">{t('login.title')}</h2>
        <p className="auth-card-sub">{t('login.sub')}</p>
        <div className="auth-card-actions">
          <a href={authUrl} className="btn btn-primary">{t('login.continue')}</a>
          <Link to="/splitdumb/" className="btn btn-secondary">{t('common.backHome')}</Link>
        </div>
      </div>
    </div>
  );
}

export default Login;
