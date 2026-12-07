import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { api, getSelectedMember, setSelectedMember, clearSelectedMember, removeRecentGroup } from '../api';
import { GroupPage } from '@splitdumb/ui';
import AttachmentManager from '../components/AttachmentManager';

function Group() {
  const { code } = useParams();
  const navigate = useNavigate();
  const [group, setGroup] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [actor, setActor] = useState(null);
  const [actorChecked, setActorChecked] = useState(false);
  const [isAdmin, setIsAdmin] = useState(false);
  const [auditLog, setAuditLog] = useState([]);
  const [info, setInfo] = useState(null);
  const [infoLoading, setInfoLoading] = useState(false);
  const [infoError, setInfoError] = useState('');

  const refreshRequests = useRef({ group: 0, info: 0, audit: 0 });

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
    } catch (err) {
      if (requestId !== requests.group) return;
      if (err.message === 'Group not found') removeRecentGroup(code);
      setError(err.message);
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
      const data = await api.getAuditLog(code, 50);
      if (requestId === requests.audit) setAuditLog(data);
    } catch (err) {
      if (requestId === requests.audit) console.warn('Failed to load audit log:', err?.message || err);
    }
  }, [code]);

  useEffect(() => {
    const requests = refreshRequests.current;
    return () => { requests.group++; requests.info++; requests.audit++; };
  }, [code]);

  // Deferred to a microtask so the fetch effects don't synchronously
  // cascade renders (react-hooks/set-state-in-effect).
  useEffect(() => { queueMicrotask(fetchGroup); }, [fetchGroup]);
  useEffect(() => { if (group) queueMicrotask(() => { fetchAuditLog(); }); }, [group, fetchAuditLog]);
  // Info loads alongside the group (guarded inside fetchInfo)
  useEffect(() => { queueMicrotask(fetchInfo); }, [fetchInfo]);

  useEffect(() => {
    api.me().then(user => {
      setIsAdmin(user?.role === 'admin');
    }).catch(() => {
      setIsAdmin(false);
    });
  }, []);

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
    editMember: async (id, data) => api.editMember(code, id, data),
    addSubgroup: async (data) => api.addSubgroup(code, data),
    updateSubgroup: async (id, data) => api.updateSubgroup(code, id, data),
    deleteSubgroup: async (id) => api.deleteSubgroup(code, id),
    addSettlement: async (data) => api.addSettlement(code, data),
    confirmSettlement: async (id) => api.confirmSettlement(code, id, 'confirmed'),
    disputeSettlement: async (id) => api.confirmSettlement(code, id, 'disputed'),
    cancelSettlement: async (id) => api.cancelSettlement(code, id),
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

  if (!actorChecked) return <div className="loading"><div className="spinner" /><p>Loading...</p></div>;
  if (loading) return <div className="loading"><div className="spinner" /><p>Loading group...</p></div>;
  if (!group) return <div className="error">{error || 'Group not found'}</div>;

  // Normalize data for shared component
  const normalizedGroup = { name: group.name, code: group.code };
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
      features={{ admin: isAdmin, searchFilter: true, auditLog: true, multiPayer: true, attachments: true }}
      onLeave={handleLeave}
      onSwitchIdentity={handleSwitchActor}
      isAdmin={isAdmin}
      auditEntries={auditLog}
      info={info}
      infoLoading={infoLoading}
      infoError={infoError}
      onRefresh={() => { fetchGroup(); fetchAuditLog(); fetchInfo(); }}
      onRefreshInfo={fetchInfo}
      AttachmentManager={AttachmentManager}
      attachmentProps={{ code }}
    />
  );
}

export default Group;