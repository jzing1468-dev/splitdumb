import { useState, useEffect } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import { api, removeRecentGroup, AUTH_SERVICE } from '../api';
import { useI18n, BrandMarkIcon, LockIcon } from '@splitdumb/ui';
import { CURRENCIES, DEFAULT_CURRENCY } from '@splitdumb/core/currencies';

function Home() {
  const { t } = useI18n();
  const [groupName, setGroupName] = useState('');
  const [retentionMode, setRetentionMode] = useState('auto_archive');
  const [defaultLang, setDefaultLang] = useState('zh');
  const [currencyMode, setCurrencyMode] = useState('fixed');
  const [baseCurrency, setBaseCurrency] = useState(DEFAULT_CURRENCY);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState('');
  const [recent, setRecent] = useState([]);
  const [isAdmin, setIsAdmin] = useState(false);
  const [authChecked, setAuthChecked] = useState(false);
  const navigate = useNavigate();

  useEffect(() => {
    const saved = JSON.parse(localStorage.getItem('splitdumb_groups') || '[]').slice(0, 6);
    if (saved.length === 0) return;
    let cancelled = false;
    api.getGroupsSummary(saved.map(g => g.code))
      .then((res) => {
        if (cancelled) return;
        const map = res?.results || {};
        const valid = [];
        for (const g of saved) {
          const r = map[g.code];
          if (r?.status === 200) {
            valid.push({ code: g.code, name: r.name });
          } else if (r?.status === 401 || r?.status === 404) {
            removeRecentGroup(g.code);
          }
        }
        setRecent(valid);
      })
      .catch(() => {
        if (!cancelled) setRecent([]);
      });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    api.me().then(user => {
      setIsAdmin(user?.role === 'admin' || user?.role === 'group_admin');
    }).catch(() => {
      setIsAdmin(false);
    }).finally(() => setAuthChecked(true));
  }, []);

  const createGroup = async (e) => {
    e.preventDefault();
    if (!groupName.trim()) return;
    setCreating(true);
    setError('');
    try {
      const group = await api.createGroup(groupName.trim(), { retention_mode: retentionMode, default_lang: defaultLang, base_currency: baseCurrency, currency_mode: currencyMode });
      navigate(`/splitdumb/group/${group.code}`);
    } catch (err) { setError(err.message); }
    finally { setCreating(false); }
  };

  return (
    <div style={{ padding: 0 }}>
      <div className="hero">
        <span className="icon-badge is-brand hero-brand-badge"><BrandMarkIcon size={28} /></span>
        <h1 className="hero-title">SplitDumb</h1>
        <p className="hero-sub">{t('home.subtitle')}</p>
      </div>

      {isAdmin && (
        <div className="card">
          <div className="card-title">{t('home.createTitle')}</div>
          <form onSubmit={createGroup}>
            <div className="form-group">
              <input className="form-input" placeholder={t('home.groupNamePlaceholder')}
                value={groupName} onChange={e => setGroupName(e.target.value)} maxLength={50} autoFocus />
            </div>
            <div className="form-group">
              <label className="form-label" htmlFor="home-retention-select">{t('home.retention')}</label>
              <select
                id="home-retention-select"
                className="form-input"
                value={retentionMode}
                onChange={e => setRetentionMode(e.target.value)}
              >
                <option value="auto_archive">{t('home.retention90')}</option>
                <option value="evergreen">{t('home.retentionEvergreen')}</option>
              </select>
            </div>
            <div className="form-group">
              <label className="form-label" htmlFor="home-lang-select">{t('home.defaultLang')}</label>
              <select
                id="home-lang-select"
                className="form-input"
                value={defaultLang}
                onChange={e => setDefaultLang(e.target.value)}
              >
                <option value="en">{t('home.langEn')}</option>
                <option value="zh">{t('home.langZh')}</option>
              </select>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              <div className="form-group">
                <label className="form-label" htmlFor="home-currency-mode-select">{t('home.currencyMode')}</label>
                <select
                  id="home-currency-mode-select"
                  className="form-input"
                  value={currencyMode}
                  onChange={e => setCurrencyMode(e.target.value)}
                >
                  <option value="fixed">{t('admin.currencyModeFixed')}</option>
                  <option value="variable">{t('admin.currencyModeVariable')}</option>
                </select>
              </div>
              <div className="form-group">
                <label className="form-label" htmlFor="home-currency-select">{t('home.baseCurrency')}</label>
                <select
                  id="home-currency-select"
                  className="form-input"
                  value={baseCurrency}
                  onChange={e => setBaseCurrency(e.target.value)}
                >
                  {CURRENCIES.map(c => (
                    <option key={c.code} value={c.code}>{c.code} ({c.symbol.trim()})</option>
                  ))}
                </select>
              </div>
            </div>
            {error && <div className="error" style={{ margin: '0 0 12px' }}>{error}</div>}
            <button className="btn btn-primary" type="submit" disabled={creating || !groupName.trim()}>
              {creating ? t('home.creating') : t('home.createBtn')}
            </button>
          </form>
        </div>
      )}

      {!isAdmin && recent.length === 0 && (
        <div className="card" style={{ textAlign: 'center', color: 'var(--text-dim)', fontSize: '0.9rem', lineHeight: 1.5 }}>
          {t('home.invitePrompt')}
        </div>
      )}

      {recent.length > 0 && (
        <>
          <div className="section-label" style={{ marginTop: 8 }}>{t('home.recentGroups')}</div>
          <div className="recent-groups">
            {recent.map(g => (
              <Link key={g.code} to={`/splitdumb/group/${g.code}`} className="recent-group-chip">
                {g.name} <span style={{ color: 'var(--text-muted)', fontFamily: 'var(--font-mono)', fontSize: '0.7rem' }}>{g.code}</span>
              </Link>
            ))}
          </div>
        </>
      )}

      {!isAdmin && authChecked && (
        <div style={{ textAlign: 'center', padding: '28px 24px' }}>
          <a href={`${AUTH_SERVICE}/login?from=${encodeURIComponent(window.location.origin + '/splitdumb/')}`}
            className="inline-icon"
            style={{ color: 'var(--text-dim)', fontSize: '0.78rem', textDecoration: 'none' }}>
            <LockIcon size={13} />
            <span>{t('home.adminLogin')}</span>
          </a>
        </div>
      )}
    </div>
  );
}

export default Home;