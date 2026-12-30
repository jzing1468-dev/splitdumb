import { useState, useEffect, useMemo } from 'react';
import { Link } from 'react-router-dom';
import { api, AUTH_SERVICE } from '../api';
import { copyText, ConfirmDialog, useI18n, LockIcon, CloseIcon, CheckIcon } from '@splitdumb/ui';
import { CURRENCIES, DEFAULT_CURRENCY } from '@splitdumb/core/currencies';

function formatShortDate(iso, lang) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString(lang === 'zh' ? 'zh-CN' : undefined, { month: 'short', day: 'numeric' });
}

function Admin() {
  const { lang, t } = useI18n();
  const [groups, setGroups] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [authUser, setAuthUser] = useState(null);
  const [copiedCode, setCopiedCode] = useState(null);
  const [busyCode, setBusyCode] = useState(null);

  // Filter & search
  const [filterTab, setFilterTab] = useState('active'); // 'active' | 'archived' | 'all'
  const [search, setSearch] = useState('');

  // Inline create group
  const [showCreate, setShowCreate] = useState(false);
  const [newName, setNewName] = useState('');
  const [newRetention, setNewRetention] = useState('auto_archive');
  const [newDefaultLang, setNewDefaultLang] = useState('zh');
  const [newCurrencyMode, setNewCurrencyMode] = useState('fixed');
  const [newBaseCurrency, setNewBaseCurrency] = useState(DEFAULT_CURRENCY);
  const [creating, setCreating] = useState(false);

  // Manage modal & confirm dialog
  const [managingCode, setManagingCode] = useState(null);
  const [manageError, setManageError] = useState('');
  const [confirmState, setConfirmState] = useState(null);

  useEffect(() => {
    if (!managingCode || confirmState) return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape' && document.querySelectorAll('[role="dialog"][aria-modal="true"]').length <= 1) {
        setManagingCode(null);
        setManageError('');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [managingCode, confirmState]);

  const loadGroups = async () => {
    setLoading(true);
    setError('');
    try {
      setGroups(await api.adminGroups());
    } catch (err) {
      if (err.status === 401 || err.status === 403) {
        setAuthUser(null);
      } else {
        setError(err.message || t('common.loadFailed'));
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    api.me().then(user => {
      if (user?.role === 'admin' || user?.role === 'group_admin') {
        setAuthUser(user);
        loadGroups();
      } else {
        setAuthUser(null);
        setLoading(false);
      }
    }).catch(() => {
      setAuthUser(null);
      setLoading(false);
    });
  }, []);

  const replaceGroup = (updated) => {
    setGroups(prev => prev.map(g => (g.code === updated.code ? { ...g, ...updated } : g)));
  };

  const copyInvite = async (g) => {
    if (!g?.invite_token) return;
    const url = `${window.location.origin}/splitdumb/join/${g.invite_token}`;
    const ok = await copyText(url);
    if (ok) {
      setCopiedCode(g.code);
      setTimeout(() => setCopiedCode(null), 2000);
    } else {
      window.prompt(t('admin.copyInvite') + ':', url);
    }
  };

  const handleCreate = async (e) => {
    e.preventDefault();
    if (!newName.trim() || creating) return;
    setCreating(true);
    setError('');
    try {
      const created = await api.createGroup(newName.trim(), { retention_mode: newRetention, default_lang: newDefaultLang, base_currency: newBaseCurrency, currency_mode: newCurrencyMode });
      setGroups(prev => [{ ...created, member_count: 0, expense_count: 0 }, ...prev]);
      setNewName('');
      setNewRetention('auto_archive');
      setNewDefaultLang('zh');
      setNewCurrencyMode('fixed');
      setNewBaseCurrency(DEFAULT_CURRENCY);
      setShowCreate(false);
      setFilterTab('active');
    } catch (err) {
      setError(err.message || t('common.actionFailed'));
    } finally {
      setCreating(false);
    }
  };

  const runGroupAction = async (code, fn, { inModal = false } = {}) => {
    setBusyCode(code);
    if (inModal) setManageError('');
    else setError('');
    try {
      const updated = await fn();
      if (updated) replaceGroup(updated);
    } catch (err) {
      if (err.status === 401 || err.status === 403) setAuthUser(null);
      else if (inModal) setManageError(err.message || t('common.actionFailed'));
      else setError(err.message || t('common.actionFailed'));
    } finally {
      setBusyCode(null);
    }
  };

  const askConfirm = (title, message, onConfirm, confirmLabel = t('common.confirm'), opts = {}) => {
    setConfirmState({
      title,
      message,
      onConfirm,
      confirmLabel,
      destructive: opts.destructive !== undefined ? opts.destructive : true,
      showTrash: Boolean(opts.showTrash),
    });
  };

  const counts = useMemo(() => {
    let active = 0;
    let archived = 0;
    for (const g of groups) {
      if (g.is_archived) archived++;
      else active++;
    }
    return { active, archived, all: groups.length };
  }, [groups]);

  const filteredGroups = useMemo(() => {
    const q = search.trim().toLowerCase();
    return groups.filter(g => {
      if (filterTab === 'active' && g.is_archived) return false;
      if (filterTab === 'archived' && !g.is_archived) return false;
      if (!q) return true;
      return (g.name || '').toLowerCase().includes(q)
        || (g.code || '').toLowerCase().includes(q)
        || (g.owner_username || '').toLowerCase().includes(q);
    });
  }, [groups, filterTab, search]);

  const managedGroup = managingCode ? groups.find(g => g.code === managingCode) || null : null;

  if (loading) return <div className="loading"><div className="spinner" /><p>{t('admin.loading')}</p></div>;

  if (!authUser) {
    const authUrl = `${AUTH_SERVICE}/login?from=${encodeURIComponent(window.location.origin + '/splitdumb/admin')}`;
    return (
      <div className="auth-card-wrap">
        <div className="card auth-card">
          <div className="auth-card-icon"><span className="icon-badge is-round is-slate" style={{ margin: 0 }}><LockIcon size={22} /></span></div>
          <h2 className="auth-card-title">{t('admin.accessRequired')}</h2>
          <p className="auth-card-sub">{t('admin.accessSub')}</p>
          <div className="auth-card-actions">
            <a href={authUrl} className="btn btn-primary">{t('login.continue')}</a>
            <Link to="/splitdumb/" className="btn btn-secondary">{t('common.backHome')}</Link>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="shell-page">
      <div className="shell-topbar">
        <div className="shell-topbar-left">
          <h1 className="shell-title">{t('admin.title')}</h1>
          <span className="admin-user-pill">
            {authUser.username} · {t(`role.${authUser.role}`) || authUser.role}
          </span>
        </div>
        <div className="shell-topbar-right" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          {authUser.role === 'admin' && (
            <a href={`${AUTH_SERVICE}/users`} className="btn btn-secondary btn-xs" style={{ textDecoration: 'none' }}>
              {t('admin.users')}
            </a>
          )}
          <a href={`${AUTH_SERVICE}/settings`} className="btn btn-secondary btn-xs" style={{ textDecoration: 'none' }}>
            {t('admin.account')}
          </a>
          <button
            type="button"
            className={`btn btn-xs ${showCreate ? 'btn-secondary' : 'btn-primary'}`}
            onClick={() => setShowCreate(v => !v)}
          >
            {showCreate ? t('common.cancel') : t('admin.newGroup')}
          </button>
        </div>
      </div>

      {error && <div className="error" style={{ marginBottom: 12 }}>{error}</div>}

      {showCreate && (
        <div className="card admin-create-card">
          <div className="card-title">{t('home.createTitle')}</div>
          <form onSubmit={handleCreate}>
            <div className="form-group">
              <input
                className="form-input"
                placeholder={t('home.groupNamePlaceholder')}
                value={newName}
                onChange={e => setNewName(e.target.value)}
                maxLength={50}
                autoFocus
              />
            </div>
            <div className="form-group">
              <label className="form-label" htmlFor="admin-retention-select">{t('home.retention')}</label>
              <select
                id="admin-retention-select"
                className="form-input"
                value={newRetention}
                onChange={e => setNewRetention(e.target.value)}
              >
                <option value="auto_archive">{t('home.retention90')}</option>
                <option value="evergreen">{t('home.retentionEvergreen')}</option>
              </select>
            </div>
            <div className="form-group">
              <label className="form-label" htmlFor="admin-lang-select">{t('home.defaultLang')}</label>
              <select
                id="admin-lang-select"
                className="form-input"
                value={newDefaultLang}
                onChange={e => setNewDefaultLang(e.target.value)}
              >
                <option value="en">{t('home.langEn')}</option>
                <option value="zh">{t('home.langZh')}</option>
              </select>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              <div className="form-group">
                <label className="form-label" htmlFor="admin-currency-mode-select">{t('home.currencyMode')}</label>
                <select
                  id="admin-currency-mode-select"
                  className="form-input"
                  value={newCurrencyMode}
                  onChange={e => setNewCurrencyMode(e.target.value)}
                >
                  <option value="fixed">{t('home.currencyModeFixed')}</option>
                  <option value="variable">{t('home.currencyModeVariable')}</option>
                </select>
              </div>
              <div className="form-group">
                <label className="form-label" htmlFor="admin-currency-select">{t('home.baseCurrency')}</label>
                <select
                  id="admin-currency-select"
                  className="form-input"
                  value={newBaseCurrency}
                  onChange={e => setNewBaseCurrency(e.target.value)}
                >
                  {CURRENCIES.map(c => (
                    <option key={c.code} value={c.code}>{c.code} ({c.symbol.trim()})</option>
                  ))}
                </select>
              </div>
            </div>
            <div className="admin-create-actions">
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => setShowCreate(false)}>
                {t('common.cancel')}
              </button>
              <button type="submit" className="btn btn-primary btn-sm" disabled={creating || !newName.trim()}>
                {creating ? t('home.creating') : t('home.createBtn')}
              </button>
            </div>
          </form>
        </div>
      )}

      <div className="admin-toolbar">
        <div className="admin-tabs" role="tablist" aria-label="Filter groups">
          {[
            ['active', t('admin.tabActive', { count: counts.active })],
            ['archived', t('admin.tabArchived', { count: counts.archived })],
            ['all', t('admin.tabAll', { count: counts.all })],
          ].map(([key, label]) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={filterTab === key}
              className={`admin-tab ${filterTab === key ? 'active' : ''}`}
              onClick={() => setFilterTab(key)}
            >
              {label}
            </button>
          ))}
        </div>
        <input
          className="form-input admin-search"
          type="search"
          placeholder={t('admin.searchPlaceholder')}
          value={search}
          onChange={e => setSearch(e.target.value)}
          aria-label={t('admin.searchPlaceholder')}
        />
      </div>

      {filteredGroups.length === 0 ? (
        <div className="card">
          <div className="empty-state">
            <p>{groups.length === 0 ? t('admin.noGroups') : t('admin.noMatches')}</p>
          </div>
        </div>
      ) : (
        <div className="admin-group-list">
          {filteredGroups.map(g => {
            const expiryText = g.expires_at ? formatShortDate(g.expires_at, lang) : '';
            const activityText = g.last_activity_at ? formatShortDate(g.last_activity_at, lang) : '';
            const lifecycleLabel = g.is_archived
              ? t('admin.archived')
              : g.retention_mode === 'evergreen'
                ? t('admin.evergreen')
                : expiryText ? t('admin.autoArchiveExpires', { date: expiryText }) : t('admin.autoArchive');

            return (
              <div key={g.id} className="card admin-group-card">
                <div className="admin-group-head">
                  <Link to={`/splitdumb/group/${g.code}`} className="admin-group-name">
                    {g.name}
                  </Link>
                  <span className={`admin-badge ${g.is_archived ? 'admin-badge-warn' : ''}`}>
                    {lifecycleLabel}
                  </span>
                </div>

                <div className="admin-group-meta">
                  <code className="admin-code">{g.code}</code>
                  {authUser.role === 'admin' && g.owner_username && (
                    <>
                      <span>·</span>
                      <span>{t('admin.owner', { owner: g.owner_username })}</span>
                    </>
                  )}
                  <span>·</span>
                  <span>{t('admin.membersCount', { count: g.member_count || 0 })}</span>
                  <span>·</span>
                  <span>{t((g.expense_count || 0) === 1 ? 'admin.expensesCountOne' : 'admin.expensesCount', { count: g.expense_count || 0 })}</span>
                  {activityText && (
                    <>
                      <span>·</span>
                      <span>{t('admin.activeDate', { date: activityText })}</span>
                    </>
                  )}
                </div>

                {(!g.invite_enabled || g.roster_locked || g.default_lang === 'en' || (g.base_currency && g.base_currency !== 'USD') || g.currency_mode === 'variable') && (
                  <div className="admin-group-flags">
                    {g.base_currency && g.base_currency !== 'USD' && <span className="admin-badge">{g.base_currency}</span>}
                    {g.currency_mode === 'variable' && <span className="admin-badge">{t('admin.currencyModeVariable')}</span>}
                    {g.default_lang === 'en' && <span className="admin-badge">EN</span>}
                    {!g.invite_enabled && <span className="admin-badge">{t('admin.invitesPaused')}</span>}
                    {g.roster_locked && <span className="admin-badge">{t('admin.rosterLocked')}</span>}
                  </div>
                )}

                <div className="admin-group-actions">
                  {g.invite_enabled && g.invite_token && (
                    <button
                      type="button"
                      className="btn btn-secondary btn-xs"
                      onClick={() => copyInvite(g)}
                    >
                      {copiedCode === g.code ? <><CheckIcon size={12} /><span>{t('admin.copiedInvite')}</span></> : t('admin.copyInvite')}
                    </button>
                  )}
                  <Link to={`/splitdumb/group/${g.code}`} className="btn btn-secondary btn-xs" style={{ textDecoration: 'none' }}>
                    {t('common.open')}
                  </Link>
                  <button
                    type="button"
                    className="btn btn-secondary btn-xs"
                    onClick={() => setManagingCode(g.code)}
                  >
                    {t('admin.manage')}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {managedGroup && (
        <div className="modal-backdrop" onClick={() => { setManagingCode(null); setManageError(''); }}>
          <div className="modal" role="dialog" aria-modal="true" aria-label={managedGroup.name} onClick={e => e.stopPropagation()} style={{ maxWidth: 440 }}>
            <div className="modal-header">
              <div className="modal-title" style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
                {managedGroup.name}
              </div>
              <button type="button" className="modal-close" onClick={() => { setManagingCode(null); setManageError(''); }} aria-label={t('common.close')}><CloseIcon size={16} /></button>
            </div>
            {manageError && <div className="error" role="alert" style={{ marginBottom: 12 }}>{manageError}</div>}
            <div className="admin-manage-list">
              <div className="admin-manage-row">
                <div className="admin-manage-info">
                  <div className="admin-manage-label">{t('home.retention')}</div>
                  <div className="admin-manage-sub">
                    {managedGroup.retention_mode === 'evergreen'
                      ? t('admin.retentionSubEvergreen')
                      : t('admin.retentionSub90')}
                  </div>
                </div>
                <button
                  type="button"
                  className="btn btn-secondary btn-xs"
                  disabled={busyCode === managedGroup.code}
                  onClick={() => runGroupAction(managedGroup.code, () =>
                    api.updateGroupSettings(managedGroup.code, {
                      retention_mode: managedGroup.retention_mode === 'evergreen' ? 'auto_archive' : 'evergreen',
                    }), { inModal: true }
                  )}
                >
                  {managedGroup.retention_mode === 'evergreen' ? t('admin.setAutoArchive90') : t('admin.setEvergreen')}
                </button>
              </div>

              <div className="admin-manage-row">
                <div className="admin-manage-info">
                  <div className="admin-manage-label">{t('admin.defaultLangLabel')}</div>
                  <div className="admin-manage-sub">{t('admin.defaultLangSub')}</div>
                </div>
                <button
                  type="button"
                  className="btn btn-secondary btn-xs"
                  disabled={busyCode === managedGroup.code}
                  onClick={() => runGroupAction(managedGroup.code, () =>
                    api.updateGroupSettings(managedGroup.code, {
                      default_lang: managedGroup.default_lang === 'zh' ? 'en' : 'zh',
                    }), { inModal: true }
                  )}
                >
                  {managedGroup.default_lang === 'zh' ? t('home.langZh') : t('home.langEn')}
                </button>
              </div>

              <div className="admin-manage-row">
                <div className="admin-manage-info">
                  <div className="admin-manage-label">{t('admin.currencyModeLabel')}</div>
                  <div className="admin-manage-sub">
                    {managedGroup.currency_mode === 'variable' ? t('admin.currencyModeVariableSub') : t('admin.currencyModeFixedSub')}
                  </div>
                </div>
                <button
                  type="button"
                  className="btn btn-secondary btn-xs"
                  disabled={busyCode === managedGroup.code}
                  onClick={() => runGroupAction(managedGroup.code, () =>
                    api.updateGroupSettings(managedGroup.code, {
                      currency_mode: managedGroup.currency_mode === 'variable' ? 'fixed' : 'variable',
                    }), { inModal: true }
                  )}
                >
                  {managedGroup.currency_mode === 'variable' ? t('admin.currencyModeVariable') : t('admin.currencyModeFixed')}
                </button>
              </div>

              <div className="admin-manage-row">
                <div className="admin-manage-info">
                  <div className="admin-manage-label">{t('admin.baseCurrencyLabel')}</div>
                  <div className="admin-manage-sub">{t('admin.baseCurrencySub')}</div>
                </div>
                <select
                  className="form-input"
                  style={{ width: 'auto', minWidth: 96, padding: '4px 8px', fontSize: '0.82rem' }}
                  disabled={busyCode === managedGroup.code}
                  value={managedGroup.base_currency || DEFAULT_CURRENCY}
                  onChange={(e) => {
                    const nextCur = e.target.value;
                    const prevCur = managedGroup.base_currency || DEFAULT_CURRENCY;
                    if (nextCur === prevCur) return;
                    const applyChange = () => runGroupAction(managedGroup.code, () =>
                      api.updateGroupSettings(managedGroup.code, { base_currency: nextCur }), { inModal: true }
                    );
                    if ((managedGroup.expense_count || 0) > 0 || (managedGroup.settlement_count || 0) > 0) {
                      askConfirm(
                        t('admin.baseCurrencyConfirmTitle'),
                        t('admin.baseCurrencyConfirmMsg', { from: prevCur, to: nextCur }),
                        applyChange,
                        t('common.confirm'),
                        { destructive: false }
                      );
                    } else {
                      applyChange();
                    }
                  }}
                >
                  {!CURRENCIES.some(c => c.code === (managedGroup.base_currency || DEFAULT_CURRENCY)) && (
                    <option value={managedGroup.base_currency || DEFAULT_CURRENCY}>{managedGroup.base_currency || DEFAULT_CURRENCY}</option>
                  )}
                  {CURRENCIES.map(c => (
                    <option key={c.code} value={c.code}>{c.code} ({c.symbol.trim()})</option>
                  ))}
                </select>
              </div>

              <div className="admin-manage-row">
                <div className="admin-manage-info">
                  <div className="admin-manage-label">{t('admin.archiveStatus')}</div>
                  <div className="admin-manage-sub">
                    {managedGroup.is_archived ? t('admin.archivedMembers410') : t('admin.active')}
                  </div>
                </div>
                <button
                  type="button"
                  className="btn btn-secondary btn-xs"
                  disabled={busyCode === managedGroup.code}
                  onClick={() => runGroupAction(managedGroup.code, () =>
                    managedGroup.is_archived ? api.reopenGroup(managedGroup.code) : api.archiveGroup(managedGroup.code), { inModal: true }
                  )}
                >
                  {managedGroup.is_archived ? (managedGroup.retention_mode === 'evergreen' ? t('admin.reopenEvergreen') : t('admin.reopen90')) : t('admin.archiveNow')}
                </button>
              </div>

              <div className="admin-manage-row">
                <div className="admin-manage-info">
                  <div className="admin-manage-label">{t('admin.inviteLink')}</div>
                  <div className="admin-manage-sub">
                    {managedGroup.invite_enabled ? t('admin.enabledForMembers') : t('admin.paused')}
                  </div>
                </div>
                <div className="admin-manage-btns">
                  <button
                    type="button"
                    className="btn btn-secondary btn-xs"
                    disabled={busyCode === managedGroup.code}
                    onClick={() => runGroupAction(managedGroup.code, () =>
                      api.updateGroupSettings(managedGroup.code, { invite_enabled: !managedGroup.invite_enabled }), { inModal: true }
                    )}
                  >
                    {managedGroup.invite_enabled ? t('admin.pauseInvites') : t('admin.resumeInvites')}
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary btn-xs"
                    disabled={busyCode === managedGroup.code}
                    onClick={() => runGroupAction(managedGroup.code, () => api.rotateInvite(managedGroup.code), { inModal: true })}
                  >
                    {t('admin.rotateLink')}
                  </button>
                </div>
              </div>

              <div className="admin-manage-row">
                <div className="admin-manage-info">
                  <div className="admin-manage-label">{t('admin.memberRoster')}</div>
                  <div className="admin-manage-sub">
                    {managedGroup.roster_locked ? t('admin.rosterLockedDesc') : t('admin.rosterOpenDesc')}
                  </div>
                </div>
                <button
                  type="button"
                  className="btn btn-secondary btn-xs"
                  disabled={busyCode === managedGroup.code}
                  onClick={() => runGroupAction(managedGroup.code, () =>
                    api.updateGroupSettings(managedGroup.code, { roster_locked: !managedGroup.roster_locked }), { inModal: true }
                  )}
                >
                  {managedGroup.roster_locked ? t('admin.unlockRoster') : t('admin.lockRoster')}
                </button>
              </div>

              <div className="admin-manage-row admin-manage-divider">
                <div className="admin-manage-info">
                  <div className="admin-manage-label">{t('admin.resetAccess')}</div>
                  <div className="admin-manage-sub">{t('admin.resetAccessSub')}</div>
                </div>
                <button
                  type="button"
                  className="btn btn-xs admin-btn-danger-pill"
                  disabled={busyCode === managedGroup.code}
                  onClick={() => askConfirm(
                    t('admin.revokeConfirmTitle'),
                    t('admin.revokeConfirmMsg', { name: managedGroup.name }),
                    () => runGroupAction(managedGroup.code, () => api.revokeGroupAccess(managedGroup.code), { inModal: true }),
                    t('admin.revokeConfirmBtn')
                  )}
                >
                  {t('admin.revokeAll')}
                </button>
              </div>

              {managedGroup.can_delete !== false && (
              <div className="admin-manage-row">
                <div className="admin-manage-info">
                  <div className="admin-manage-label">{t('admin.deleteGroup')}</div>
                  <div className="admin-manage-sub">{t('admin.deleteGroupSub')}</div>
                </div>
                <button
                  type="button"
                  className="btn btn-xs admin-btn-danger-pill"
                  disabled={busyCode === managedGroup.code}
                  onClick={() => askConfirm(
                    t('admin.deleteGroup'),
                    t('admin.deleteConfirmMsg', { name: managedGroup.name, code: managedGroup.code }),
                    async () => {
                      setBusyCode(managedGroup.code);
                      try {
                        await api.deleteGroup(managedGroup.code);
                        setGroups(prev => prev.filter(g => g.code !== managedGroup.code));
                        setManagingCode(null);
                      } catch (err) {
                        setManageError(err.message || t('common.deleteFailed'));
                      } finally {
                        setBusyCode(null);
                      }
                    },
                    t('admin.deleteGroup'),
                    { destructive: true, showTrash: true }
                  )}
                >
                  {t('common.delete')}
                </button>
              </div>
              )}
            </div>
          </div>
        </div>
      )}

      {confirmState && (
        <ConfirmDialog
          title={confirmState.title}
          message={confirmState.message}
          confirmLabel={confirmState.confirmLabel}
          destructive={confirmState.destructive !== false}
          showTrash={Boolean(confirmState.showTrash)}
          onConfirm={() => {
            const fn = confirmState.onConfirm;
            setConfirmState(null);
            fn?.();
          }}
          onClose={() => setConfirmState(null)}
        />
      )}
    </div>
  );
}

export default Admin;
