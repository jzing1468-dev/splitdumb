import { useState, useEffect, useRef } from 'react';
import { BrowserRouter, Routes, Route, Link, useLocation } from 'react-router-dom';
import Home from './pages/Home';
import Group from './pages/Group';
import Join from './pages/Join';
import Login from './pages/Login';
import Logout from './pages/Logout';
import Admin from './pages/Admin';
import { api, AUTH_SERVICE } from './api';
import { I18nProvider, useI18n, BrandMarkIcon, SunIcon, MoonIcon } from '@splitdumb/ui';
import '@splitdumb/ui/styles.css';

function Layout() {
  const { setLang, t } = useI18n();
  const [loggedIn, setLoggedIn] = useState(false);
  const [canAccessAdmin, setCanAccessAdmin] = useState(false);
  const [authChecked, setAuthChecked] = useState(false);
  const [theme, setTheme] = useState(() => {
    try { return localStorage.getItem('splitdumb_theme') === 'dark' ? 'dark' : 'light'; }
    catch { return 'light'; }
  });
  const location = useLocation();
  const prevPathRef = useRef(null);
  const lastFocusCheckRef = useRef(0);
  const isGroupRoute = location.pathname.startsWith('/splitdumb/group/');

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try { localStorage.setItem('splitdumb_theme', theme); } catch { /* ignore storage errors */ }
  }, [theme]);

  useEffect(() => {
    // Re-sync theme when navigating back from GroupPage, which has its own toggle
    queueMicrotask(() => {
      try {
        const stored = localStorage.getItem('splitdumb_theme') === 'dark' ? 'dark' : 'light';
        setTheme(prev => (prev === stored ? prev : stored));
      } catch { /* ignore storage errors */ }
    });
  }, [location.pathname]);

  useEffect(() => {
    const prevPath = prevPathRef.current;
    prevPathRef.current = location.pathname;
    if (location.pathname === '/splitdumb/logout') {
      queueMicrotask(() => {
        setLoggedIn(false);
        setCanAccessAdmin(false);
        setAuthChecked(true);
      });
      return;
    }
    let cancelled = false;
    const forceRefresh =
      location.pathname === '/splitdumb/login' ||
      prevPath === '/splitdumb/login' ||
      prevPath === '/splitdumb/logout';
    api.me({ force: forceRefresh }).then(user => {
      if (!cancelled) {
        setLoggedIn(!!user?.role);
        setCanAccessAdmin(user?.role === 'admin' || user?.role === 'group_admin');
        lastFocusCheckRef.current = Date.now();
      }
    }).catch(() => {
      if (!cancelled) {
        setLoggedIn(false);
        setCanAccessAdmin(false);
        lastFocusCheckRef.current = Date.now();
      }
    }).finally(() => {
      if (!cancelled) setAuthChecked(true);
    });
    return () => { cancelled = true; };
  }, [location.pathname]);

  useEffect(() => {
    const onVisibilityChange = () => {
      if (document.visibilityState !== 'visible') return;
      if (location.pathname === '/splitdumb/logout') return;
      if (Date.now() - lastFocusCheckRef.current < 5_000) return;
      lastFocusCheckRef.current = Date.now();
      api.me({ force: true }).then(user => {
        setLoggedIn(!!user?.role);
        setCanAccessAdmin(user?.role === 'admin' || user?.role === 'group_admin');
      }).catch(() => {
        setLoggedIn(false);
        setCanAccessAdmin(false);
      });
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => document.removeEventListener('visibilitychange', onVisibilityChange);
  }, [location.pathname]);

  const loginUrl = `${AUTH_SERVICE}/login?from=${encodeURIComponent(window.location.origin + '/splitdumb/admin')}`;

  return (
    <div className="app">
      {!isGroupRoute && (
        <header className="app-shell-nav">
          <Link to="/splitdumb/" className="app-shell-brand">
            <span className="brand-mark-sm"><BrandMarkIcon size={14} /></span>
            <span>SplitDumb</span>
          </Link>
          <nav className="app-shell-actions" aria-label="Primary navigation">
            {location.pathname !== '/splitdumb/' && (
              <Link to="/splitdumb/" className="shell-pill-btn">{t('nav.home')}</Link>
            )}
            {authChecked && canAccessAdmin && location.pathname !== '/splitdumb/admin' && (
              <Link to="/splitdumb/admin" className="shell-pill-btn">{t('nav.admin')}</Link>
            )}
            <button
              type="button"
              className="shell-pill-btn"
              onClick={() => setLang(l => (l === 'zh' ? 'en' : 'zh'))}
              title={t('nav.langTitle')}
            >
              {t('nav.langToggle')}
            </button>
            <button
              type="button"
              className="shell-pill-btn"
              onClick={() => setTheme(t => (t === 'dark' ? 'light' : 'dark'))}
              title="Switch light/dark theme"
            >
              {theme === 'dark' ? <SunIcon size={13} /> : <MoonIcon size={13} />}
              <span>{theme === 'dark' ? t('nav.light') : t('nav.dark')}</span>
            </button>
            {authChecked && (loggedIn ? (
              <Link to="/splitdumb/logout" className="shell-pill-btn">{t('nav.logout')}</Link>
            ) : (
              <a href={loginUrl} className="shell-pill-btn">{t('nav.login')}</a>
            ))}
          </nav>
        </header>
      )}

      <div className="app-main">
        <Routes>
          <Route path="/splitdumb/" element={<Home />} />
          <Route path="/splitdumb/join/:token" element={<Join />} />
          <Route path="/splitdumb/group/:code" element={<Group />} />
          <Route path="/splitdumb/login" element={<Login />} />
          <Route path="/splitdumb/logout" element={<Logout />} />
          <Route path="/splitdumb/admin" element={<Admin />} />
        </Routes>
      </div>
    </div>
  );
}

function App() {
  return (
    <I18nProvider>
      <BrowserRouter>
        <Layout />
      </BrowserRouter>
    </I18nProvider>
  );
}

export default App;
