import { useEffect } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import { authLogout, clearAuthState } from '../api';
import { useI18n } from '@splitdumb/ui';

function Logout() {
  const { t } = useI18n();
  const navigate = useNavigate();

  useEffect(() => {
    let cancelled = false;
    authLogout()
      .catch(() => {})
      .finally(() => {
        clearAuthState();
        if (!cancelled) {
          navigate('/splitdumb/', { replace: true });
        }
      });
    return () => { cancelled = true; };
  }, [navigate]);

  return (
    <div className="auth-card-wrap">
      <div className="card auth-card">
        <div className="spinner" />
        <p className="auth-card-sub" style={{ marginTop: 12 }}>
          {t('logout.signingOut')}
        </p>
        <Link to="/splitdumb/" className="btn btn-secondary" style={{ marginTop: 12 }}>{t('common.backHome')}</Link>
      </div>
    </div>
  );
}

export default Logout;
