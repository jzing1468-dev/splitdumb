import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useParams, useNavigate, Link } from 'react-router-dom';
import { api, AUTH_SERVICE, getSelectedMember, setSelectedMember, clearSelectedMember, removeRecentGroup } from '../api';
import { GroupPage, useI18n, LockIcon, ArchiveIcon } from '@splitdumb/ui';
import AttachmentManager from '../components/AttachmentManager';

function Group() {
  const { applyDefaultLang, t } = useI18n();
  const { code } = useParams();
  const navigate = useNavigate();
  const [group, setGroup] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [errorStatus, setErrorStatus] = useState(null);
  const [errorCode, setErrorCode] = useState('');
  const [actor, setActor] = useState(null);
  const [actorChecked, setActorChecked] = useState(false);
  const [auditLog, setAuditLog] = useState([]);
  const [info, setInfo] = useState(null);
  const [infoLoading, setInfoLoading] = useState(false);
  const [infoError, setInfoError] = useState('');

  const refreshRequests = useRef({ group: 0, info: 0, audit: 0 });
  const historyVisitedRef = useRef(false);

  // Only the latest issued read may publish data, errors or loading state.
  // Mutation-triggered refreshes invalidate older reads before they can undo
  // an acknowledged edit or reintroduce a deleted resource.
  const fetchGroup = useCallback(async () => {
    const requests = refreshRequests.current;
    const requestId = ++requests.group;
    try {
      const data = await api.getGroup(code);
      if (requestId !== requests.group) return;
      setGroup(data);
      setError('');
      setErrorStatus(null);
      setErrorCode('');
    } catch (err) {
      if (requestId !== requests.group) return;
      if (err.status === 401 || err.status === 404 || err.message === 'Group not found') removeRecentGroup(code);
      setError(err.message);
      setErrorStatus(err.status || null);
      setErrorCode(err.body?.code || '');
    } finally {
      if (requestId === requests.group) setLoading(false);
    }
  }, [code]);

  const fetchInfo = useCallback(async () => {
    if (typeof api.getGroupInfo !== 'function') return;
    const requests = refreshRequests.current;
    const requestId = ++requests.info;
    setInfoLoading(true);
    try {
      const data = await api.getGroupInfo(code);
      if (requestId !== requests.info) return;
      setInfo(data);
      setInfoError('');
    } catch (err) {
      if (requestId === requests.info) setInfoError(err.message || 'Failed to load group info');
    } finally {
      if (requestId === requests.info) setInfoLoading(false);
    }
  }, [code]);

  const fetchAuditLog = useCallback(async () => {
    const requests = refreshRequests.current;
    const requestId = ++requests.audit;
    try {
      const data = await api.getAuditLog(code, 200);
      if (requestId === requests.audit) setAuditLog(data);
    } catch (err) {
      if (requestId === requests.audit) console.warn('Failed to load audit log:', err?.message || err);
    }
  }, [code]);

  useEffect(() => {
    const requests = refreshRequests.current;
    historyVisitedRef.current = false;
    return () => { requests.group++; requests.info++; requests.audit++; };
  }, [code]);

  // Deferred to a microtask so the fetch effects don't synchronously
  // cascade renders (react-hooks/set-state-in-effect).
  useEffect(() => { queueMicrotask(fetchGroup); }, [fetchGroup]);
  // Info loads alongside the group (guarded inside fetchInfo). Audit log is
  // lazy-loaded only after the user opens the History sub-tab.
  useEffect(() => { queueMicrotask(fetchInfo); }, [fetchInfo]);

  const handleHistoryOpen = useCallback(() => {
    historyVisitedRef.current = true;
    fetchAuditLog();
  }, [fetchAuditLog]);

  const isAdmin = Boolean(group?.can_manage);

  useEffect(() => {
    queueMicrotask(() => {
      const saved = getSelectedMember(code);
      if (saved?.id) {
        // Re-attach color from group members if not stored
        if (group && !saved.color) {
          const m = group.members?.find(m => m.id === saved.id);
          if (m) saved.color = m.color;
        }
        setActor(saved);
      }
      setActorChecked(true);
    });
  }, [code, group]);

  useEffect(() => {
    if (group?.default_lang) {
      applyDefaultLang(group.default_lang);
    }
  }, [group?.default_lang, applyDefaultLang]);

  useEffect(() => {
    if (group) {
      const saved = JSON.parse(localStorage.getItem('splitdumb_groups') || '[]');
      const entry = saved.find(g => g.code === group.code);
      if (!entry) {
        saved.push({ code: group.code, name: group.name });
        localStorage.setItem('splitdumb_groups', JSON.stringify(saved));
      } else if (entry.name !== group.name) {
        // Keep the recent-groups label in sync after a rename
        entry.name = group.name;
        localStorage.setItem('splitdumb_groups', JSON.stringify(saved));
      }
    }
  }, [group]);

  const adapter = useMemo(() => ({
    addExpense: async (data) => api.addExpense(code, data),
    editExpense: async (id, data) => api.editExpense(code, id, data),
    deleteExpense: async (id) => api.deleteExpense(code, id),
    addMember: async (name) => api.addMember(code, name),
    addMembersBatch: async (names) => api.addMembersBatch(code, names),
    extractMembersFromImage: async (file, mode) => api.extractMembersFromImage(code, file, mode),
    editMember: async (id, data) => api.editMember(code, id, data),
    setMemberExpensesDone: async (id, done) => api.setMemberExpensesDone(code, id, done),
    addSubgroup: async (data) => api.addSubgroup(code, data),
    updateSubgroup: async (id, data) => api.updateSubgroup(code, id, data),
    deleteSubgroup: async (id) => api.deleteSubgroup(code, id),
    addSettlement: async (data) => api.addSettlement(code, data),
    confirmSettlement: async (id) => api.confirmSettlement(code, id, 'confirmed'),
    unconfirmSettlement: async (id) => api.confirmSettlement(code, id, 'pending'),
    disputeSettlement: async (id) => api.confirmSettlement(code, id, 'disputed'),
    cancelSettlement: async (id) => api.cancelSettlement(code, id),
    uploadSettlementAttachment: async (settlementId, file) => api.uploadSettlementAttachment(code, settlementId, file),
    deleteSettlementAttachment: async (attId) => api.deleteSettlementAttachment(code, attId),
    getSettlementAttachmentUrl: (attId) => api.getSettlementAttachmentUrl(code, attId),
    removeMember: async (id) => api.removeMember(code, id, true),
    addNote: async (data) => api.addNote(code, data),
    editNote: async (id, data) => api.editNote(code, id, data),
    deleteNote: async (id) => api.deleteNote(code, id),
    // Group info utilities (Release 1-3)
    saveStay: async (data) => api.saveStay(code, data),
    deleteStay: async () => api.deleteStay(code),
    saveTravelPlan: async (memberId, data) => api.saveTravelPlan(code, memberId, data),
    deleteTravelPlan: async (memberId) => api.deleteTravelPlan(code, memberId),
    addList: async (data) => api.addList(code, data),
    updateList: async (id, data) => api.updateList(code, id, data),
    deleteList: async (id) => api.deleteList(code, id),
    addItem: async (listId, data) => api.addItem(code, listId, data),
    updateItem: async (itemId, data) => api.updateItem(code, itemId, data),
    deleteItem: async (itemId) => api.deleteItem(code, itemId),
    deleteGroup: async () => api.deleteGroup(code),
    updateGroup: async (data) => api.updateGroup(code, data),
    updateGroupSettings: async (data) => api.updateGroupSettings(code, data),
    getExchangeRate: async (from, to) => api.getExchangeRate(from, to),
    archiveGroup: async () => api.archiveGroup(code),
    reopenGroup: async () => api.reopenGroup(code),
    rotateInvite: async () => api.rotateInvite(code),
    revokeGroupAccess: async () => api.revokeGroupAccess(code),
    uploadAttachment: async (expenseId, file) => api.uploadAttachment(code, expenseId, file),
    selectMember: (member) => {
      setSelectedMember(code, { id: member.id, name: member.name, color: member.color });
      setActor({ id: member.id, name: member.name, color: member.color });
    },
  }), [code]);

  const handleSwitchActor = () => {
    clearSelectedMember(code);
    setActor(null);
  };

  const handleLeave = () => {
    navigate('/splitdumb/');
  };

  if (!actorChecked) return <div className="loading"><div className="spinner" /><p>{t('common.loading')}</p></div>;
  if (loading) return <div className="loading"><div className="spinner" /><p>{t('group.loading')}</p></div>;
  if (!group) {
    if (errorStatus === 401 || errorCode === 'GROUP_ACCESS_REQUIRED') {
      const loginUrl = `${AUTH_SERVICE}/login?from=${encodeURIComponent(window.location.href)}`;
      return (
        <div style={{ maxWidth: 420, margin: '36px auto', padding: '0 16px' }}>
          <div className="card" style={{ textAlign: 'center', padding: '28px 22px' }}>
            <div className="icon-badge is-round is-slate"><LockIcon size={22} /></div>
            <h2 style={{ margin: '0 0 8px', fontSize: '1.15rem' }}>{t('group.accessRequiredTitle')}</h2>
            <p style={{ color: 'var(--text-dim)', fontSize: '0.88rem', margin: '0 0 20px', lineHeight: 1.5 }}>
              {t('group.accessRequiredSub')}
            </p>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <Link to="/splitdumb/" className="btn btn-secondary">{t('common.backHome')}</Link>
              <a href={loginUrl} className="inline-icon" style={{ color: 'var(--text-dim)', fontSize: '0.8rem', textDecoration: 'none', marginTop: 4, justifyContent: 'center' }}>
                <LockIcon size={13} />
                <span>{t('home.adminLogin')}</span>
              </a>
            </div>
          </div>
        </div>
      );
    }
    if (errorStatus === 410 || errorCode === 'GROUP_ARCHIVED') {
      return (
        <div style={{ maxWidth: 420, margin: '36px auto', padding: '0 16px' }}>
          <div className="card" style={{ textAlign: 'center', padding: '28px 22px' }}>
            <div className="icon-badge is-round is-amber"><ArchiveIcon size={22} /></div>
            <h2 style={{ margin: '0 0 8px', fontSize: '1.15rem' }}>{t('group.archivedTitle')}</h2>
            <p style={{ color: 'var(--text-dim)', fontSize: '0.88rem', margin: '0 0 20px', lineHeight: 1.5 }}>
              {t('group.archivedSub')}
            </p>
            <Link to="/splitdumb/" className="btn btn-secondary">{t('common.backHome')}</Link>
          </div>
        </div>
      );
    }
    return <div className="error">{error || t('group.notFound')}</div>;
  }

  // Normalize data for shared component
  const normalizedGroup = {
    name: group.name,
    code: group.code,
    invite_enabled: !!group.invite_enabled,
    roster_locked: !!group.roster_locked,
    retention_mode: group.retention_mode || 'auto_archive',
    default_lang: group.default_lang || 'zh',
    base_currency: group.base_currency || 'USD',
    currency_mode: group.currency_mode === 'variable' ? 'variable' : 'fixed',
    is_archived: !!group.is_archived,
    expires_at: group.expires_at || null,
    expenses_updated_at: group.expenses_updated_at || null,
    invite_token: group.invite_token || null,
  };
  const shareUrl = group.invite_enabled && group.invite_token
    ? `${window.location.origin}/splitdumb/join/${group.invite_token}`
    : null;
  const normalizedMembers = group.members || [];
  const normalizedExpenses = (group.expenses || []).map(e => ({
    ...e,
    payer_name: e.payer_name,
  }));
  const normalizedSettlements = group.settlements || [];
  const normalizedNotes = group.notes || [];
  const normalizedBalances = group.balances || {};
  const normalizedTransactions = group.simplifiedDebts || [];

  return (
    <GroupPage
      group={normalizedGroup}
      members={normalizedMembers}
      subgroups={group.subgroups || []}
      expenses={normalizedExpenses}
      settlements={normalizedSettlements}
      notes={normalizedNotes}
      balances={normalizedBalances}
      transactions={normalizedTransactions}
      actor={actor}
      adapter={adapter}
      shareUrl={shareUrl}
      rosterLocked={!!group.roster_locked}
      features={{ admin: isAdmin, searchFilter: true, auditLog: true, multiPayer: true, attachments: true }}
      onLeave={handleLeave}
      onSwitchIdentity={handleSwitchActor}
      isAdmin={isAdmin}
      auditEntries={auditLog}
      info={info}
      infoLoading={infoLoading}
      infoError={infoError}
      onRefresh={() => Promise.all([fetchGroup(), fetchInfo(), historyVisitedRef.current ? fetchAuditLog() : Promise.resolve()])}
      onRefreshLedger={() => Promise.all([fetchGroup(), historyVisitedRef.current ? fetchAuditLog() : Promise.resolve()])}
      onRefreshInfo={fetchInfo}
      onHistoryOpen={handleHistoryOpen}
      AttachmentManager={AttachmentManager}
      attachmentProps={{ code }}
    />
  );
}

export default Group;