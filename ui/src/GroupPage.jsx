import { useState, useMemo, useEffect, useLayoutEffect, useRef } from 'react';
import { CATEGORY_MAP } from '@splitdumb/core/categories';
import { CURRENCIES, DEFAULT_CURRENCY, formatMoney, formatSignedMoney, getCurrencySymbol } from '@splitdumb/core/currencies';
import AddExpense from './AddExpense';
import AddSettlement from './AddSettlement';
import IdentityPicker from './IdentityPicker';
import ProfileEdit from './ProfileEdit';
import ImportMembersModal from './ImportMembersModal';
import ConfirmDialog from './ConfirmDialog';
import GroupInfoSheet, { isStayFilled } from './GroupInfoSheet';
import { stripNoteMarkdown } from './noteSearch';
import MoneyFlowAudit from './MoneyFlowAudit';
import { computeSettlementReadiness, formatRelativeTime, parseDbTimestampMs } from './settlementReadiness';
import {
  ProgressRingIcon,
  CheckCircleIcon,
  FilledCheckCircleIcon,
  RefreshIcon,
  ChevronDownIcon,
  CloseIcon,
  MoreHorizontalIcon,
  SearchIcon,
  ArrowLeftRightIcon,
  SunIcon,
  MoonIcon,
  LinkIcon,
  TrashIcon,
  PencilIcon,
  PaperclipIcon,
  PinIcon,
  HistoryIcon,
  CompassIcon,
  CheckIcon,
  AlertTriangleIcon,
  ClockIcon,
  WalletIcon,
  CategoryIcon,
} from './Icons';
import { copyText } from './clipboard';
import { useI18n } from './i18n';

/**
 * Shared GroupPage — pure React, receives data and callbacks as props.
 *
 * Props:
 *   - group: { name, code }
 *   - members: array of { id, name, color, ... }
 *   - expenses: array of expense objects
 *   - settlements: array of settlement objects
 *   - balances: object { [id]: { balance } }
 *   - transactions: array of { from: { id, name }, to: { id, name }, amount }
 *   - actor: { id, name, color } or null
 *   - adapter: { addMember, addExpense, editExpense, deleteExpense, addSettlement, confirmSettlement?, disputeSettlement?, removeMember?, deleteGroup? }
 *   - features: { admin: bool, searchFilter: bool, auditLog: bool, multiPayer: bool, attachments: bool }
 *   - onLeave: () => void (optional)
 *   - onSwitchIdentity: () => void (optional)
 *   - extraHeader: React node (optional, for connection status etc.)
 *   - AttachmentManager: React component (optional, server app only)
 *   - isAdmin: bool (optional)
 *   - auditEntries: array (optional, for audit log tab)
 *   - onRefresh: () => void (optional, called after mutations to refetch data)
 */
const AUDIT_BADGE_STYLES = {
  create:      { bg: 'rgba(22, 163, 74, 0.14)', color: 'var(--green)' },
  confirmed:   { bg: 'rgba(22, 163, 74, 0.14)', color: 'var(--green)' },
  update:      { bg: 'rgba(59, 130, 246, 0.14)', color: 'var(--accent)' },
  disputed:    { bg: 'rgba(217, 119, 6, 0.16)', color: 'var(--amber-text)' },
  unconfirmed: { bg: 'var(--surface2)', color: 'var(--text-dim)' },
  delete:      { bg: 'rgba(220, 38, 38, 0.14)', color: 'var(--red)' },
  other:       { bg: 'var(--surface2)', color: 'var(--text-dim)' },
};

function describeAuditEntry(entry, members, baseCurrency = DEFAULT_CURRENCY, t = (k) => k) {
  const rawChanges = entry?.changes;
  let ch = {};
  if (rawChanges && typeof rawChanges === 'object') {
    ch = rawChanges;
  } else if (typeof rawChanges === 'string') {
    try { ch = JSON.parse(rawChanges) || {}; } catch { ch = {}; }
  }
  const memberName = (id) => {
    if (!id) return '';
    return members?.find(m => m.id === id)?.name || '';
  };
  const strVal = (v) => {
    if (v == null) return '';
    if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') return String(v);
    if (typeof v === 'object' && ('from' in v || 'to' in v)) {
      return `${strVal(v.from)} → ${strVal(v.to)}`;
    }
    try { return JSON.stringify(v); } catch { return ''; }
  };
  const fmtMoney = (v) => formatMoney(v, baseCurrency);

  const type = strVal(entry?.entity_type);
  const action = strVal(entry?.action);
  let badgeText = action;
  let badgeKind = AUDIT_BADGE_STYLES[action] ? action : 'other';
  let summary = `${action} ${type}`;
  let primaryDetail = '';
  const subDetails = [];

  if (type === 'settlement') {
    const from = strVal(ch.from) || '?';
    const to = strVal(ch.to) || '?';
    const amt = fmtMoney(ch.amount);
    primaryDetail = `${from} → ${to}${amt ? ` · ${amt}` : ''}`;
    if (action === 'create') {
      badgeText = t('gp.auditMarkedPaid');
      badgeKind = 'create';
      summary = t('gp.auditSumMarkedPaid');
    } else if (action === 'confirmed') {
      badgeText = t('gp.auditConfirmed');
      badgeKind = 'confirmed';
      summary = t('gp.auditSumConfirmed');
    } else if (action === 'disputed') {
      badgeText = t('gp.auditDisputed');
      badgeKind = 'disputed';
      summary = t('gp.auditSumDisputed');
    } else if (action === 'unconfirmed') {
      badgeText = t('gp.auditUndidConfirm');
      badgeKind = 'unconfirmed';
      summary = t('gp.auditSumReverted');
    } else if (action === 'pending') {
      badgeText = t('gp.auditPending');
      badgeKind = 'unconfirmed';
      summary = t('gp.auditSumPending');
    } else if (action === 'delete') {
      badgeText = t('gp.auditCancelled');
      badgeKind = 'delete';
      summary = t('gp.auditSumCancelled');
    }
    if (ch.settled_currency && ch.settled_amount != null) {
      subDetails.push(t('settle.settledAs', { amount: formatMoney(ch.settled_amount, ch.settled_currency), rate: ch.exchange_rate || '' }));
    }
    if (ch.previous_status && ch.status && ch.previous_status !== ch.status) {
      const statusLabel = (s) => {
        const sv = strVal(s);
        return sv === 'pending' ? t('gp.settleStatusPending')
          : sv === 'confirmed' ? t('gp.settleStatusConfirmed')
            : sv === 'disputed' ? t('gp.settleStatusDisputed')
              : sv;
      };
      subDetails.push(t('gp.auditStatusChange', { from: statusLabel(ch.previous_status), to: statusLabel(ch.status) }));
    } else if (action === 'delete' && ch.previous_status) {
      const sv = strVal(ch.previous_status);
      const lbl = sv === 'pending' ? t('gp.settleStatusPending')
        : sv === 'confirmed' ? t('gp.settleStatusConfirmed')
          : sv === 'disputed' ? t('gp.settleStatusDisputed')
            : sv;
      subDetails.push(t('gp.auditWasStatus', { status: lbl }));
    }
  } else if (type === 'settlement_attachment') {
    primaryDetail = ch.filename ? strVal(ch.filename) : '';
    if (action === 'upload') {
      badgeText = t('gp.auditProofAdded');
      badgeKind = 'create';
      summary = t('gp.auditSumProofAdded');
    } else if (action === 'delete') {
      badgeText = t('gp.auditProofRemoved');
      badgeKind = 'delete';
      summary = t('gp.auditSumProofRemoved');
    }
  } else if (type === 'expense') {
    const desc = strVal(ch.description || ch.prev_description);
    const amt = fmtMoney(ch.amount);
    const payer = strVal(ch.payer) || memberName(ch.payer_id);
    if (action === 'create') {
      badgeText = t('gp.auditAdded');
      badgeKind = 'create';
      summary = t('gp.auditSumExpAdded');
    } else if (action === 'update') {
      badgeText = t('gp.auditEdited');
      badgeKind = 'update';
      summary = t('gp.auditSumExpEdited');
    } else if (action === 'delete') {
      badgeText = t('gp.auditDeleted');
      badgeKind = 'delete';
      summary = t('gp.auditSumExpDeleted');
    }
    const parts = [];
    if (desc) parts.push(desc);
    if (amt) parts.push(amt);
    if (payer) parts.push(t('gp.auditPaidBy', { name: payer }));
    primaryDetail = parts.join(' · ');

    if (action === 'update') {
      if (ch.prev_amount != null && ch.amount != null && Number(ch.prev_amount) !== Number(ch.amount)) {
        subDetails.push(t('gp.auditAmountChange', { from: fmtMoney(ch.prev_amount), to: fmtMoney(ch.amount) }));
      }
      if (ch.prev_description && ch.description && ch.prev_description !== ch.description) {
        subDetails.push(t('gp.auditDescChange', { from: strVal(ch.prev_description), to: strVal(ch.description) }));
      }
      if (ch.prev_payer && payer && ch.prev_payer !== payer) {
        subDetails.push(t('gp.auditPayerChange', { from: strVal(ch.prev_payer), to: payer }));
      }
    }
    const meta = [];
    if (ch.currency && ch.original_amount != null) {
      meta.push(`${formatMoney(ch.original_amount, ch.currency)}${ch.exchange_rate ? ` @ ${ch.exchange_rate}` : ''}`);
    }
    if (ch.date) meta.push(strVal(ch.date));
    if (ch.split_type) {
      const stKey = `split.${strVal(ch.split_type)}`;
      const stLbl = t(stKey);
      meta.push(stLbl === stKey ? strVal(ch.split_type) : stLbl);
    }
    if (ch.category) {
      const catKey = `cat.${strVal(ch.category)}`;
      const catLbl = t(catKey);
      meta.push(catLbl === catKey ? strVal(ch.category) : catLbl);
    }
    if (meta.length > 0) subDetails.push(meta.join(' · '));

    if (ch.splits && typeof ch.splits === 'object' && !Array.isArray(ch.splits)) {
      const splitStr = Object.entries(ch.splits)
        .map(([n, v]) => `${n} ${fmtMoney(v)}`)
        .join(', ');
      if (splitStr) subDetails.push(t('gp.auditSplits', { list: splitStr }));
    }
  } else if (type === 'member') {
    if (action === 'create') { badgeText = t('gp.auditAdded'); badgeKind = 'create'; summary = t('gp.auditSumMemAdded'); }
    else if (action === 'update') { badgeText = t('gp.auditUpdated'); badgeKind = 'update'; summary = t('gp.auditSumMemUpdated'); }
    else if (action === 'delete') { badgeText = t('gp.auditRemoved'); badgeKind = 'delete'; summary = t('gp.auditSumMemRemoved'); }
    else if (action === 'expenses_done') { badgeText = t('gp.auditExpensesDone'); badgeKind = 'confirmed'; summary = t('gp.auditSumExpensesDone'); }
    else if (action === 'expenses_undone') { badgeText = t('gp.auditExpensesUndone'); badgeKind = 'unconfirmed'; summary = t('gp.auditSumExpensesUndone'); }
    if (ch.name) {
      primaryDetail = strVal(ch.name);
      const fieldLabel = (k) => (k === 'venmo_link' ? 'Venmo' : k === 'zelle_handle' ? 'Zelle' : k === 'name' ? t('gp.nameLabel') : k);
      const otherKeys = Object.keys(ch).filter(k => k !== 'name' && k !== 'group_code' && action !== 'expenses_done' && action !== 'expenses_undone');
      if (otherKeys.length > 0) subDetails.push(t('gp.auditUpdatedFields', { fields: otherKeys.map(fieldLabel).join(', ') }));
    } else {
      primaryDetail = Object.keys(ch).filter(k => k !== 'group_code').join(', ');
    }
    if (action === 'delete' && ch.balance != null) {
      subDetails.push(`${t('gp.auditBalance', { amount: fmtMoney(ch.balance) })}${ch.force ? t('gp.auditForced') : ''}`);
    }
  } else if (type === 'subgroup') {
    if (action === 'create') { badgeText = t('gp.auditAdded'); badgeKind = 'create'; summary = t('gp.auditSumSgCreated'); }
    else if (action === 'update') { badgeText = t('gp.auditUpdated'); badgeKind = 'update'; summary = t('gp.auditSumSgUpdated'); }
    else if (action === 'delete') { badgeText = t('gp.auditDeleted'); badgeKind = 'delete'; summary = t('gp.auditSumSgDeleted'); }
    primaryDetail = strVal(ch.label);
  } else if (type === 'attachment') {
    badgeText = action === 'upload' ? t('gp.auditUploaded') : t('gp.auditDeleted');
    badgeKind = action === 'upload' ? 'create' : 'delete';
    summary = action === 'upload' ? t('gp.auditSumAttUploaded') : t('gp.auditSumAttDeleted');
    primaryDetail = ch.filename ? strVal(ch.filename) : '';
  } else if (type === 'group') {
    badgeText = action;
    badgeKind = action === 'delete' ? 'delete' : action === 'create' ? 'create' : 'update';
    summary = t('gp.auditGroupAction', { action });
    if (ch.name) primaryDetail = `${strVal(ch.name)}${ch.code ? ` (${strVal(ch.code)})` : ''}`;
    else {
      const kv = Object.entries(ch).map(([k, v]) => `${k}: ${strVal(v)}`);
      if (kv.length > 0) primaryDetail = kv.join(' · ');
    }
  } else {
    primaryDetail = strVal(ch.title || ch.text || ch.member || ch.name || ch.filename);
  }

  return {
    badgeText: strVal(badgeText),
    badgeKind,
    summary: strVal(summary),
    primaryDetail: strVal(primaryDetail),
    subDetails: subDetails.map(strVal).filter(Boolean),
  };
}

function GroupPage({
  group,
  members,
  subgroups = [],
  expenses,
  settlements,
  notes,
  balances,
  transactions,
  actor,
  adapter,
  features = {},
  onLeave,
  onSwitchIdentity,
  extraHeader,
  AttachmentManager,
  attachmentProps,
  isAdmin,
  auditEntries,
  onRefresh,
  onRefreshLedger,
  onHistoryOpen,
  info,
  infoLoading,
  infoError,
  onRefreshInfo,
  shareUrl: shareUrlProp,
  rosterLocked = false,
  loading = false,
}) {
  const refreshLedger = onRefreshLedger || onRefresh;
  const { lang, setLang, t } = useI18n();
  const [tab, setTab] = useState('expenses');
  const [activitySub, setActivitySub] = useState('list'); // 'list' | 'summary' | 'history'
  const [settleSub, setSettleSub] = useState('list'); // 'list' | 'flow'
  const [theme, setTheme] = useState(() => {
    try { return localStorage.getItem('splitdumb_theme') === 'dark' ? 'dark' : 'light'; }
    catch { return 'light'; }
  });
  const [qaDesc, setQaDesc] = useState('');
  const [qaAmt, setQaAmt] = useState('');
  const [qaMembers, setQaMembers] = useState(() => (members || []).map(m => m.id));
  const [qaShowPicker, setQaShowPicker] = useState(false);
  const [qaExpanded, setQaExpanded] = useState(false);
  const [qaSaving, setQaSaving] = useState(false);
  const [qaError, setQaError] = useState('');
  const qaAmtRef = useRef(null);
  const [showMoreMenu, setShowMoreMenu] = useState(false);
  const moreMenuRef = useRef(null);
  const moreMenuPanelRef = useRef(null);
  const [editingMemberId, setEditingMemberId] = useState(null);
  const [memberEditDraft, setMemberEditDraft] = useState({ name: '', venmo_link: '', zelle_handle: '' });
  const [savingMemberEdit, setSavingMemberEdit] = useState(false);
  const [newMember, setNewMember] = useState('');
  const [showAddMember, setShowAddMember] = useState(false);
  const [showImportMembers, setShowImportMembers] = useState(false);
  const [showAddExpense, setShowAddExpense] = useState(false);
  const [editingExpenseId, setEditingExpenseId] = useState(null);
  const [duplicateExpenseId, setDuplicateExpenseId] = useState(null);
  const [addExpenseDraft, setAddExpenseDraft] = useState(null);
  const [copiedSummary, setCopiedSummary] = useState(false);
  const [mobilePeopleOpen, setMobilePeopleOpen] = useState(true);
  const [mobileSubgroupsOpen, setMobileSubgroupsOpen] = useState(true);
  const [showSubgroupModal, setShowSubgroupModal] = useState(false);
  const [editingSubgroup, setEditingSubgroup] = useState(null);
  const [sgLabel, setSgLabel] = useState('');
  const [sgMembers, setSgMembers] = useState([]);
  const [sgHeads, setSgHeads] = useState([]);
  const [sgNewMemberName, setSgNewMemberName] = useState('');
  const [sgAddingMember, setSgAddingMember] = useState(false);
  const [sgAddedMembers, setSgAddedMembers] = useState([]);
  const [sgSaving, setSgSaving] = useState(false);
  const [sgError, setSgError] = useState('');
  const [showAddSettlement, setShowAddSettlement] = useState(false);
  const [showInfo, setShowInfo] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [filterCategory, setFilterCategory] = useState(null);
  const [activeFilters, setActiveFilters] = useState({ mine: false, recent30: false });
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState('');
  const [showActorPicker, setShowActorPicker] = useState(false);
  const [expandedExpenseId, setExpandedExpenseId] = useState(null);
  const [showProfileEdit, setShowProfileEdit] = useState(false);
  const [copiedPay, setCopiedPay] = useState(null);
  const [showConfirmed, setShowConfirmed] = useState(false);
  const [showSettlementHistory, setShowSettlementHistory] = useState(false);
  const [historyFilter, setHistoryFilter] = useState('all');
  const [showAccessModal, setShowAccessModal] = useState(false);
  const [accessBusy, setAccessBusy] = useState(false);
  const [accessError, setAccessError] = useState('');
  const [editingGroupName, setEditingGroupName] = useState(false);
  const [groupNameDraft, setGroupNameDraft] = useState('');
  const [savingGroupName, setSavingGroupName] = useState(false);
  // Styled replacement for native confirm(): { title, message, confirmLabel, action }
  const [confirmDialog, setConfirmDialog] = useState(null);
  const [uploadingProofId, setUploadingProofId] = useState(null);
  const [showReadinessPanel, setShowReadinessPanel] = useState(false);
  const [togglingDoneId, setTogglingDoneId] = useState(null);
  const [doneExpensePrompt, setDoneExpensePrompt] = useState(null);
  const askConfirm = (title, message, action, confirmLabel = t('common.confirm'), opts = {}) =>
    setConfirmDialog({
      title,
      message,
      action,
      confirmLabel,
      destructive: opts.destructive !== undefined ? opts.destructive : true,
      showTrash: Boolean(opts.showTrash),
    });

  const baseCurrency = group?.base_currency || DEFAULT_CURRENCY;
  const currencyMode = group?.currency_mode === 'variable' ? 'variable' : 'fixed';
  const defaultSettleTarget = baseCurrency === DEFAULT_CURRENCY ? 'EUR' : DEFAULT_CURRENCY;
  const [settleConvertEnabled, setSettleConvertEnabled] = useState(false);
  const [settleTargetCurrency, setSettleTargetCurrency] = useState(defaultSettleTarget);
  const [settleExchangeRate, setSettleExchangeRate] = useState('');
  const [fetchingSettleRate, setFetchingSettleRate] = useState(false);
  const [settleRateError, setSettleRateError] = useState('');
  const settleRateReqRef = useRef(0);

  useEffect(() => {
    settleRateReqRef.current += 1;
    setFetchingSettleRate(false);
    setSettleConvertEnabled(false);
    setSettleTargetCurrency(baseCurrency === DEFAULT_CURRENCY ? 'EUR' : DEFAULT_CURRENCY);
    setSettleExchangeRate('');
    setSettleRateError('');
  }, [group?.code, baseCurrency]);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try { localStorage.setItem('splitdumb_theme', theme); } catch {}
  }, [theme]);

  useEffect(() => {
    if (features.auditLog && (tab === 'debts' || (tab === 'expenses' && activitySub === 'history'))) {
      onHistoryOpen?.();
    }
  }, [features.auditLog, tab, activitySub, onHistoryOpen]);

  useEffect(() => {
    if (!doneExpensePrompt) return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setDoneExpensePrompt(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [doneExpensePrompt]);

  useEffect(() => {
    if (!showMoreMenu) return;
    const onPointerDown = (e) => {
      if (moreMenuRef.current && !moreMenuRef.current.contains(e.target)) {
        setShowMoreMenu(false);
      }
    };
    const onKeyDown = (e) => {
      if (e.key === 'Escape') setShowMoreMenu(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [showMoreMenu]);

  useEffect(() => {
    if (!showReadinessPanel) return;
    const onKeyDown = (e) => {
      if (e.key === 'Escape') setShowReadinessPanel(false);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [showReadinessPanel]);

  useEffect(() => {
    if (!showAccessModal || confirmDialog) return undefined;
    const onKeyDown = (e) => {
      if (e.key === 'Escape' && document.querySelectorAll('[role="dialog"][aria-modal="true"]').length <= 1) {
        setShowAccessModal(false);
        setAccessError('');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [showAccessModal, confirmDialog]);

  useEffect(() => {
    if (!showSubgroupModal || confirmDialog) return undefined;
    const onKeyDown = (e) => {
      if (e.key === 'Escape' && document.querySelectorAll('[role="dialog"][aria-modal="true"]').length <= 1) {
        setShowSubgroupModal(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [showSubgroupModal, confirmDialog]);

  useLayoutEffect(() => {
    if (!showMoreMenu) return;
    const clampMenu = () => {
      const panel = moreMenuPanelRef.current;
      if (!panel) return;
      panel.style.transform = '';
      const rect = panel.getBoundingClientRect();
      const vw = document.documentElement.clientWidth || window.innerWidth;
      const margin = 12;
      let dx = 0;
      if (rect.right > vw - margin) {
        dx = (vw - margin) - rect.right;
      } else if (rect.left < margin) {
        dx = margin - rect.left;
      }
      if (dx !== 0) {
        panel.style.transform = `translateX(${dx}px)`;
      }
    };
    clampMenu();
    window.addEventListener('resize', clampMenu);
    return () => window.removeEventListener('resize', clampMenu);
  }, [showMoreMenu, lang]);

  const prevMemberIdsRef = useRef((members || []).map(m => m.id));
  useEffect(() => {
    const nextIds = (members || []).map(m => m.id);
    const validIds = new Set(nextIds);
    const prevAllIds = prevMemberIdsRef.current;
    prevMemberIdsRef.current = nextIds;
    setQaMembers(prev => {
      const wasEveryone = prevAllIds.length === 0 || (prev.length === prevAllIds.length && prevAllIds.every(id => prev.includes(id)));
      if (wasEveryone) return nextIds;
      const kept = prev.filter(id => validIds.has(id));
      return kept.length > 0 ? kept : nextIds;
    });
  }, [members]);

  useEffect(() => {
    setQaDesc('');
    setQaAmt('');
    setQaError('');
    setQaShowPicker(false);
    setQaExpanded(false);
    setAddExpenseDraft(null);
    const nextIds = (members || []).map(m => m.id);
    prevMemberIdsRef.current = nextIds;
    setQaMembers(nextIds);
  }, [group?.code]);

  // Hooks must be called unconditionally (before any early return)
  const filteredExpenses = useMemo(() => {
    let exps = expenses || [];
    const q = searchQuery.toLowerCase().trim();
    if (q) {
      exps = exps.filter(e =>
        e.description.toLowerCase().includes(q) ||
        (e.payer_name || e.payerName)?.toLowerCase().includes(q) ||
        e.notes?.toLowerCase().includes(q)
      );
    }
    if (filterCategory) {
      exps = exps.filter(e => e.category === filterCategory);
    }
    if (activeFilters.mine && actor) {
      exps = exps.filter(e => (e.payer_id || e.payerId) === actor.id || e.splits?.some(s => (s.member_id || s.memberId) === actor.id));
    }
    if (activeFilters.recent30) {
      const cutoff = new Date();
      cutoff.setDate(cutoff.getDate() - 30);
      exps = exps.filter(e => new Date(e.date + 'T12:00:00') >= cutoff);
    }
    return exps;
  }, [expenses, searchQuery, filterCategory, activeFilters, actor]);

  // ── Skeleton components ──

  const SkeletonHeader = () => (
    <div className="skeleton-header">
      <div className="skeleton skeleton-line w-60" style={{ height: 24, marginBottom: 10 }} />
      <div className="skeleton skeleton-line w-30" style={{ height: 14 }} />
    </div>
  );

  const SkeletonMembers = () => (
    <div className="skeleton-members">
      {[0, 1, 2, 3].map(i => (
        <div key={i} className="skeleton" style={{ width: 70 + (i % 2) * 20 }} />
      ))}
    </div>
  );

  const SkeletonBalanceBar = () => (
    <div className="skeleton-balance-bar">
      <div className="skeleton skeleton-balance-total" />
      {[0, 1, 2].map(i => (
        <div key={i} className="skeleton skeleton-balance-chip" style={{ width: 80 + i * 15 }} />
      ))}
    </div>
  );

  const SkeletonExpenseList = () => (
    <div className="skeleton-card">
      {[0, 1, 2, 3].map(i => (
        <div key={i} className="skeleton-expense-row">
          <div className="skeleton-expense-left">
            <div className="skeleton skeleton-line w-60" />
            <div className="skeleton skeleton-line w-40" style={{ height: 10 }} />
          </div>
          <div className="skeleton-expense-right">
            <div className="skeleton skeleton-line w-30" style={{ width: 50 }} />
          </div>
        </div>
      ))}
    </div>
  );

  const SkeletonGroupPage = () => (
    <div className="page">
      <SkeletonHeader />
      <SkeletonMembers />
      <SkeletonBalanceBar />
      <div className="group-content">
        <div className="tabs">
          <div className="skeleton" style={{ flex: 1, height: 44, margin: '0 4px' }} />
          <div className="skeleton" style={{ flex: 1, height: 44, margin: '0 4px' }} />
        </div>
        <SkeletonExpenseList />
      </div>
    </div>
  );

  const totalSpent = useMemo(
    () => (expenses || []).reduce((sum, e) => sum + (Number(e.amount) || 0), 0),
    [expenses]
  );

  // Map each member ID to their head-of-household label if covered by a subgroup
  const coveredByHead = useMemo(() => {
    const map = {};
    for (const sg of (subgroups || [])) {
      const heads = Array.isArray(sg.head_ids) ? sg.head_ids : [];
      if (heads.length === 0) continue;
      const headNames = heads.map(hid => members?.find(m => m.id === hid)?.name).filter(Boolean).join(', ');
      if (!headNames) continue;
      for (const mid of (sg.member_ids || [])) {
        if (!heads.includes(mid) && !map[mid]) {
          map[mid] = headNames;
        }
      }
    }
    return map;
  }, [subgroups, members]);

  // Summary analytics (category totals + per-person paid vs fair share)
  const tripSummary = useMemo(() => {
    const byCat = {};
    const paidBy = {};
    const shareBy = {};
    (members || []).forEach(m => { paidBy[m.id] = 0; shareBy[m.id] = 0; });
    (expenses || []).forEach(e => {
      const catKey = e.category || 'uncategorized';
      byCat[catKey] = (byCat[catKey] || 0) + (Number(e.amount) || 0);
      let handledMulti = false;
      if (e.payers_data) {
        try {
          const ps = typeof e.payers_data === 'string' ? JSON.parse(e.payers_data) : e.payers_data;
          if (Array.isArray(ps) && ps.length > 0) {
            ps.forEach(p => {
              const pid = p.member_id || p.memberId;
              if (pid) paidBy[pid] = (paidBy[pid] || 0) + (Number(p.amount) || 0);
            });
            handledMulti = true;
          }
        } catch {}
      }
      if (!handledMulti) {
        const pid = e.payer_id || e.payerId;
        if (pid) paidBy[pid] = (paidBy[pid] || 0) + (Number(e.amount) || 0);
      }
      (e.splits || []).forEach(s => {
        const sid = s.member_id || s.memberId;
        if (sid) shareBy[sid] = (shareBy[sid] || 0) + (Number(s.share) || 0);
      });
    });
    const categories = Object.entries(byCat)
      .map(([key, total]) => ({
        key,
        label: CATEGORY_MAP[key]?.label || t('cat.uncategorized'),
        color: CATEGORY_MAP[key]?.color || 'var(--text-muted)',
        total,
        pct: totalSpent > 0 ? (total / totalSpent) * 100 : 0,
      }))
      .sort((a, b) => b.total - a.total);
    const people = (members || []).map(m => ({
      ...m,
      paid: paidBy[m.id] || 0,
      share: shareBy[m.id] || 0,
      net: balances?.[m.id]?.balance || 0,
    })).sort((a, b) => b.share - a.share);
    return { categories, people };
  }, [expenses, members, balances, totalSpent]);

  const actorMember = useMemo(
    () => (members || []).find(m => m.id === actor?.id) || null,
    [members, actor?.id]
  );
  const isActorDirectlyDone = Boolean(actorMember?.expenses_done_at);
  const readiness = useMemo(
    () => computeSettlementReadiness({
      members: members || [],
      subgroups: subgroups || [],
      expenses: expenses || [],
      settlements: settlements || [],
      transactions: transactions || [],
      expensesUpdatedAt: group?.expenses_updated_at || null,
    }),
    [members, subgroups, expenses, settlements, transactions, group?.expenses_updated_at]
  );

  useEffect(() => {
    if (readiness.phase === 'empty' && showReadinessPanel) {
      setShowReadinessPanel(false);
    }
  }, [readiness.phase, showReadinessPanel]);

  // If no actor, show identity picker
  if (!actor) {
    return (
      <IdentityPicker
        members={members}
        title={group?.name || 'Group'}
        onReady={(member) => {
          if (adapter.selectMember) adapter.selectMember(member);
          setShowActorPicker(false);
          if (onRefresh) onRefresh();
        }}
        onAddMember={adapter.addMember}
        onBack={onLeave}
        allowJoin={!rosterLocked || !!isAdmin}
      />
    );
  }

  // Loading state: show skeletons
  if (loading) {
    return <SkeletonGroupPage />;
  }

  const p2pShareUrl = `${window.location.origin}${window.location.pathname}?group=${encodeURIComponent(group.code)}`;
  const resolvedShareUrl = shareUrlProp !== undefined ? shareUrlProp : p2pShareUrl;
  const copyCode = async () => {
    if (!resolvedShareUrl) return;
    const ok = await copyText(resolvedShareUrl);
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } else {
      window.prompt(t('gp.copyInvitePrompt'), resolvedShareUrl);
    }
  };

  // Rename flow: hidden unless the adapter supports it (server app only;
  // the P2P app passes no updateGroup).
  const startEditGroupName = () => {
    setGroupNameDraft(group?.name || '');
    setEditingGroupName(true);
  };
  const saveGroupName = async () => {
    const next = groupNameDraft.trim();
    setEditingGroupName(false);
    if (!next || next === group?.name) return;
    setSavingGroupName(true);
    try {
      await adapter.updateGroup({ name: next });
      if (onRefresh) onRefresh();
    } catch (err) { setError(err.message); }
    finally { setSavingGroupName(false); }
  };

  const addMember = async () => {
    if (!newMember.trim()) return;
    try {
      await adapter.addMember(newMember.trim());
      setNewMember('');
      setShowAddMember(false);
      if (onRefresh) onRefresh();
    } catch (err) { setError(err.message); }
  };

  const removeMember = async (id, name) => {
    if (!adapter?.removeMember) return;
    askConfirm(t('gp.deleteMemberTitle'), t('gp.deleteMemberMsg', { name }), async () => {
      try {
        await adapter.removeMember(id, name);
        if (editingMemberId === id) setEditingMemberId(null);
        if (onRefresh) onRefresh();
      } catch (err) { setError(err.message); }
    }, t('exp.remove'));
  };

  const deleteExpense = async (id) => {
    askConfirm(t('gp.deleteExpenseTitle'), t('gp.deleteExpenseSimpleMsg'), async () => {
      try {
        await adapter.deleteExpense(id);
        if (refreshLedger) refreshLedger();
      } catch (err) { setError(err.message); }
    }, t('common.delete'), { destructive: true, showTrash: true });
  };

  const confirmSettlement = async (id) => {
    try {
      await adapter.confirmSettlement(id);
      if (refreshLedger) refreshLedger();
    } catch (err) { setError(err.message); }
  };

  const handleUploadSettlementProof = async (settlementId, file) => {
    if (!file || !adapter.uploadSettlementAttachment) return;
    setUploadingProofId(settlementId);
    setError('');
    try {
      await adapter.uploadSettlementAttachment(settlementId, file);
      if (refreshLedger) refreshLedger();
    } catch (err) {
      setError(err.message);
    } finally {
      setUploadingProofId(null);
    }
  };

  const handleDeleteSettlementProof = (attId, filename) => {
    if (!adapter.deleteSettlementAttachment) return;
    askConfirm(
      t('gp.deleteProofTitle'),
      t('gp.deleteProofMsg', { name: filename || '' }),
      async () => {
        setError('');
        try {
          await adapter.deleteSettlementAttachment(attId);
          if (refreshLedger) refreshLedger();
        } catch (err) {
          setError(err.message);
        }
      },
      t('common.delete'),
      { destructive: true, showTrash: true }
    );
  };

  const unconfirmSettlement = (id) => {
    askConfirm(t('gp.unconfirmTitle'), t('gp.unconfirmMsg'), async () => {
      try {
        await adapter.unconfirmSettlement(id);
        if (refreshLedger) refreshLedger();
      } catch (err) { setError(err.message); }
    }, t('gp.unconfirmBtn'), { destructive: false, showTrash: false });
  };

  const disputeSettlement = (id) => {
    askConfirm(
      t('gp.disputeConfirmTitle'),
      t('gp.disputeConfirmMsg'),
      async () => {
        try {
          await adapter.disputeSettlement(id);
          if (refreshLedger) refreshLedger();
        } catch (err) { setError(err.message); }
      },
      t('gp.disputeBtn'),
      { destructive: true, showTrash: false }
    );
  };

  const cancelSettlement = async (id) => {
    askConfirm(t('gp.cancelSettlementTitle'), t('gp.cancelSettlementMsg'), async () => {
      try {
        await adapter.cancelSettlement(id);
        if (refreshLedger) refreshLedger();
      } catch (err) { setError(err.message); }
    }, t('gp.removeRecord'), { destructive: true, showTrash: true });
  };

  // Pending (unconfirmed) payments keyed by "fromId|toId" — shown inline on debt rows
  const pendingByPair = {};
  (settlements || []).filter(s => s.status === 'pending').forEach(s => {
    const key = `${s.from_id || s.fromId}|${s.to_id || s.toId}`;
    pendingByPair[key] = (pendingByPair[key] || 0) + s.amount;
  });

  const allSettled = (transactions || []).length === 0;
  const pendingSettlements = settlements?.filter(s => s.status === 'pending') || [];
  const pendingTotal = pendingSettlements.reduce((s, x) => s + Number(x.amount || 0), 0);
  const disputedSettlements = settlements?.filter(s => s.status === 'disputed') || [];
  const disputedTotal = disputedSettlements.reduce((s, x) => s + Number(x.amount || 0), 0);

  // ── Hero metrics (004 redesign) ──
  const actorBal = balances?.[actor.id]?.balance || 0;
  const outstandingTotal = Object.values(balances || {})
    .reduce((s, b) => s + (b.balance < 0 ? -b.balance : 0), 0);
  const confirmedPaid = (settlements || [])
    .filter(s => s.status === 'confirmed')
    .reduce((s, x) => s + x.amount, 0);
  // Share of all money that ever needed to move that has moved (confirmed)
  const progressPct = (confirmedPaid + pendingTotal + disputedTotal + outstandingTotal) > 0
    ? confirmedPaid / (confirmedPaid + pendingTotal + disputedTotal + outstandingTotal)
    : 1;
  const parsedSettleRate = parseFloat(settleExchangeRate);
  const hasValidSettleRate = Number.isFinite(parsedSettleRate) && parsedSettleRate > 0;
  const isSettleConverting = Boolean(adapter?.getExchangeRate) && settleConvertEnabled && settleTargetCurrency !== baseCurrency && hasValidSettleRate;

  const fetchSettleRate = async (toCur) => {
    if (!adapter?.getExchangeRate || !toCur || toCur === baseCurrency) return;
    const reqId = ++settleRateReqRef.current;
    setFetchingSettleRate(true);
    setSettleRateError('');
    try {
      const data = await adapter.getExchangeRate(baseCurrency, toCur);
      if (reqId !== settleRateReqRef.current) return;
      if (data?.rate && Number.isFinite(Number(data.rate))) {
        setSettleExchangeRate(String(Number(data.rate.toFixed(6))));
      }
    } catch {
      if (reqId !== settleRateReqRef.current) return;
      setSettleRateError(t('currency.rateFetchError'));
    } finally {
      if (reqId === settleRateReqRef.current) setFetchingSettleRate(false);
    }
  };

  const handleToggleSettleConvert = (checked) => {
    setSettleConvertEnabled(checked);
    setSettleRateError('');
    if (checked && !settleExchangeRate && settleTargetCurrency !== baseCurrency && adapter?.getExchangeRate) {
      fetchSettleRate(settleTargetCurrency);
    }
  };

  const handleSettleTargetChange = (nextCur) => {
    settleRateReqRef.current += 1;
    setFetchingSettleRate(false);
    setSettleTargetCurrency(nextCur);
    setSettleRateError('');
    if (nextCur !== baseCurrency && adapter?.getExchangeRate) {
      fetchSettleRate(nextCur);
    }
  };

  const fmtMoney = (v) => formatMoney(v, baseCurrency);
  const initialsOf = (name) =>
    (name || '?').trim().split(/\s+/).map(w => w[0]).join('').slice(0, 2).toUpperCase() || '?';
  const fmtSigned = (v) => formatSignedMoney(v, baseCurrency);

  const getExpensePayerName = (e) => {
    if (e.payer_name) return e.payer_name;
    const payer = members?.find(m => m.id === (e.payer_id || e.payerId));
    return payer?.name || 'Unknown';
  };

  const getExpensePayerIsMulti = (e) => {
    if (e.payer_is_multi) return true;
    if (!e.payers_data) return false;
    if (Array.isArray(e.payers_data)) return e.payers_data.length > 1;
    try {
      const parsed = JSON.parse(e.payers_data);
      return Array.isArray(parsed) && parsed.length > 1;
    } catch { return false; }
  };

  const getExpenseSplitType = (e) => e.split_type || e.splitType || 'equal';
  const getExpenseDateRange = (e) => e.date_range_start || e.dateRangeStart;
  const getExpenseDateRangeEnd = (e) => e.date_range_end || e.dateRangeEnd;

  const Header = () => (
    <div className="group-header">
      <div className="group-header-row">
        <div className="group-header-left">
          {editingGroupName ? (
            <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <input
                className="form-input group-name-input"
                value={groupNameDraft}
                onChange={e => setGroupNameDraft(e.target.value)}
                maxLength={50}
                autoFocus
                aria-label="Group name"
                onKeyDown={e => {
                  if (e.key === 'Enter') saveGroupName();
                  if (e.key === 'Escape') setEditingGroupName(false);
                }}
              />
              <button className="btn btn-primary btn-xs" onClick={saveGroupName} title="Save name" aria-label="Save name"><CheckIcon size={12} /></button>
              <button className="btn btn-ghost btn-xs" onClick={() => setEditingGroupName(false)} title="Cancel" aria-label="Cancel"><CloseIcon size={12} /></button>
            </span>
          ) : (
            <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <h1 className="group-name">{group?.name}</h1>
              {adapter.updateGroup && (
                <button className="btn btn-ghost btn-xs" onClick={startEditGroupName} disabled={savingGroupName}
                  title="Rename group" aria-label="Rename group"
                  style={{ padding: '2px 8px', fontSize: '0.72rem' }}><PencilIcon size={12} /><span>Rename</span></button>
              )}
            </span>
          )}
          <div className="group-header-sub">
            <code>{group?.code}</code>
            <button className="copy-btn" onClick={copyCode} aria-label="Copy group code">{copied ? <CheckIcon size={12} /> : <LinkIcon size={12} />}</button>
          </div>
        </div>
        <div className="group-header-actions">
          {features.admin && isAdmin && (
            <button className="btn btn-sm btn-danger-outline" onClick={() => {
              askConfirm('Delete group', `Delete the entire group "${group?.name}"? All expenses, splits and settlements will be removed. This cannot be undone.`, async () => {
                try { await adapter.deleteGroup(); if (onLeave) onLeave(); }
                catch (err) { setError(err.message); }
              }, 'Delete group', { destructive: true, showTrash: true });
            }} title="Delete group"><TrashIcon size={13} /><span>Delete</span></button>
          )}
          {onLeave && (
            <button className="btn btn-sm btn-ghost" onClick={onLeave}>← Home</button>
          )}
        </div>
      </div>
      {Array.isArray(notes) && adapter.addNote && (() => {
        const pinnedPreview = (notes || []).filter(n => n.pinned)
          .map(n => {
            const firstLine = (n.body || '').split('\n')[0];
            return n.title && firstLine ? `${n.title}: ${firstLine}` : (n.title || firstLine);
          })
          .join(' · ');
        // Populated counts only; zero counts are omitted (plan §7).
        const counts = info?.counts;
        const parts = [];
        if (counts) {
          if (counts.stay) parts.push('Stay');
          if (counts.travel_plans) parts.push(`${counts.travel_plans} arrival${counts.travel_plans === 1 ? '' : 's'}`);
          if (counts.lists) parts.push(`${counts.lists} list${counts.lists === 1 ? '' : 's'}`);
          if (counts.notes) parts.push(`${counts.notes} note${counts.notes === 1 ? '' : 's'}`);
        }
        const summary = counts ? (parts.length > 0 ? parts.join(' · ') : 'Group info') : 'Group info';
        return (
          <button type="button" className="notes-strip" aria-label="Group info" onClick={() => setShowInfo(true)}>
            <span className="notes-pill inline-icon" style={{ gap: 4 }}><CompassIcon size={12} /><span>Group info</span></span>
            {pinnedPreview ? (
              <>
                <span className="notes-preview-pin" style={{ display: 'inline-flex', alignItems: 'center' }}><PinIcon size={12} /></span>
                <span className="notes-preview-txt">{pinnedPreview}</span>
              </>
            ) : (
              <span className="notes-preview-txt notes-preview-hint">{summary}</span>
            )}
            <span className="notes-preview-more">→</span>
          </button>
        );
      })()}
      {extraHeader}
      <div className="actor-badge">
        <span className="member-dot" style={{ background: actor.color || members?.find(m => m.id === actor.id)?.color || '#666' }} />
        <span className="actor-name">{actor.name}</span>
        {adapter.editMember && (
          <button className="btn btn-ghost btn-xs" onClick={() => setShowProfileEdit(true)} style={{ marginLeft: 4, padding: '2px 8px', fontSize: '0.72rem' }}>Edit Profile</button>
        )}
        {onSwitchIdentity && (
          <button className="btn btn-ghost btn-xs" onClick={onSwitchIdentity} style={{ marginLeft: 4, padding: '2px 8px', fontSize: '0.72rem' }}>Switch</button>
        )}
      </div>
    </div>
  );

  // ── Hero balance card (004 redesign) ──
  const HeroCard = () => {
    const isOwed = actorBal > 0.005;
    const owes = actorBal < -0.005;
    return (
      <div className="hero-card">
        <div className="hero-label">{isOwed ? 'You are owed' : owes ? 'You owe' : 'All square'}</div>
        <div className={`hero-amt ${isOwed ? 'hero-pos' : owes ? 'hero-neg' : 'hero-zero'}`}>
          {fmtSigned(actorBal)}
        </div>
        <div className="hero-sub">of {fmtMoney(totalSpent)} total · {members?.length || 0} members</div>
        <div className="hero-progress">
          <div className="hero-progress-labels">
            <span>{Math.round(progressPct * 100)}% settled</span>
            <span>{fmtMoney(outstandingTotal)} outstanding</span>
          </div>
          <div className="hero-bar"><div className="hero-bar-fill" style={{ width: `${Math.round(progressPct * 100)}%` }} /></div>
        </div>
        <div className="hero-cta">
          <button className="hero-btn-settle" onClick={() => setTab('debts')}>Settle up →</button>
          <button className="hero-btn-add" onClick={() => { setEditingExpenseId(null); setDuplicateExpenseId(null); setAddExpenseDraft(null); setShowAddExpense(true); }}>+ Expense</button>
        </div>
      </div>
    );
  };

  const copySettlementSummary = async () => {
    const lines = [t('gp.summaryHeader', { name: group?.name || 'Trip', total: fmtMoney(totalSpent) })];
    if (adapter?.setMemberExpensesDone && readiness.phase !== 'empty' && !readiness.allSettled) {
      if (readiness.phase === 'ready') {
        lines.push(t('gp.readinessSummaryReady'));
      } else if (readiness.phase === 'ready_updated') {
        lines.push(t('gp.readinessSummaryReadyUpdated'));
      } else if (readiness.phase === 'collecting_updated') {
        lines.push(t('gp.readinessSummaryCollectingUpdated', {
          done: readiness.confirmedMembers.length,
          total: readiness.trackedMembers.length,
        }));
      } else {
        lines.push(t('gp.readinessSummaryCollecting', {
          done: readiness.confirmedMembers.length,
          total: readiness.trackedMembers.length,
        }));
      }
    }
    if ((transactions || []).length === 0) {
      lines.push('', t('gp.summaryAllSettled'));
    } else {
      lines.push('', t('gp.summaryWhoOwes'));
      (transactions || []).forEach(d => {
        const toMember = members?.find(m => m.id === d.to.id);
        const payHints = [];
        if (toMember?.venmo_link) payHints.push(`Venmo: ${toMember.venmo_link}`);
        if (toMember?.zelle_handle) payHints.push(`Zelle: ${toMember.zelle_handle}`);
        const suffix = payHints.length > 0 ? ` (${payHints.join(' / ')})` : '';
        const convPart = isSettleConverting
          ? ` (≈ ${formatMoney(Math.round(d.amount * parsedSettleRate * 100) / 100, settleTargetCurrency)})`
          : '';
        lines.push(`${t('gp.summaryPaysLine', { from: d.from.name, to: d.to.name, amount: fmtMoney(d.amount) })}${convPart}${suffix}`);
      });
      if (isSettleConverting) {
        lines.push('', t('gp.summaryRate', { base: baseCurrency, rate: parsedSettleRate, target: settleTargetCurrency }));
      }
    }
    const ok = await copyText(lines.join('\n'));
    if (ok) {
      setCopiedSummary(true);
      setTimeout(() => setCopiedSummary(false), 2000);
    }
  };

  const exportExpensesCsv = () => {
    const memberList = members || [];
    const esc = (v) => {
      let s = String(v ?? '');
      // Neutralize spreadsheet formula injection (CWE-1236) on non-numeric text cells
      if (!/^-?\d+(\.\d+)?$/.test(s) && /^[=+\-@\t\r]/.test(s)) {
        s = `'${s}`;
      }
      return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const header = ['Date', 'Description', 'Category', 'Split Type', 'Paid By', `Total (${baseCurrency})`, 'Currency', 'Original Amount', 'Exchange Rate', ...memberList.map(m => m.name)];
    const rows = (expenses || []).map(e => {
      const splitMap = Object.fromEntries((e.splits || []).map(s => [s.member_id || s.memberId, Number(s.share || 0)]));
      const isForeign = Boolean(e.currency && e.currency !== baseCurrency && e.original_amount != null);
      return [
        e.date || '',
        e.description || '',
        CATEGORY_MAP[e.category]?.label || e.category || '',
        getExpenseSplitType(e),
        getExpensePayerName(e),
        Number(e.amount || 0).toFixed(2),
        isForeign ? e.currency : baseCurrency,
        isForeign ? Number(e.original_amount).toFixed(2) : '',
        isForeign && e.exchange_rate != null ? String(e.exchange_rate) : '',
        ...memberList.map(m => (splitMap[m.id] !== undefined ? splitMap[m.id].toFixed(2) : '0.00')),
      ];
    });
    const csv = [header, ...rows].map(r => r.map(esc).join(',')).join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${(group?.code || 'splitdumb').toLowerCase()}-expenses.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  // ── People grid (004 redesign — replaces member chips + balance chips) ──
  const PeopleGrid = () => (
    <div className="side-section">
      <button
        type="button"
        className="side-section-toggle"
        onClick={() => setMobilePeopleOpen(v => !v)}
      >
        <span>Members ({members?.length || 0})</span>
        <ChevronDownIcon size={11} className={mobilePeopleOpen ? '' : 'chev-rot-right'} />
      </button>
      <div className={`people-grid ${mobilePeopleOpen ? '' : 'mobile-collapsed'}`}>
      {members?.map(m => {
        const bal = balances?.[m.id]?.balance || 0;
        const isActor = m.id === actor?.id;
        const headLabel = coveredByHead[m.id];
        return (
          <span key={m.id} className={`pcard ${isActor ? 'pcard-mine' : ''}`}>
            <span className="pcard-avatar" style={{ background: m.color || '#999' }}>{initialsOf(m.name)}</span>
            <span className="pcard-main">
              <span className="pcard-name">{m.name}{isActor ? ' (you)' : ''}</span>
              <span className={`pcard-bal ${bal > 0.005 ? 'balance-positive' : bal < -0.005 ? 'balance-negative' : 'balance-zero'}`}>
                {fmtSigned(bal)}
              </span>
              {headLabel && (
                <span style={{ fontSize: '0.64rem', color: 'var(--text-muted)', lineHeight: 1.1 }}>
                  Billed to {headLabel}
                </span>
              )}
            </span>
            {features.admin && isAdmin && adapter.removeMember && (
              <button className="action-btn pcard-remove" onClick={() => removeMember(m.id, m.name)} title={`Remove ${m.name}`} aria-label={`Remove ${m.name}`}><CloseIcon size={12} /></button>
            )}
          </span>
        );
      })}
      {(!rosterLocked || isAdmin) && (showAddMember ? (
        <span className="pcard pcard-add-form">
          <input className="form-input" style={{ padding: '4px 8px', fontSize: '0.8rem' }} placeholder="Name" value={newMember} onChange={e => setNewMember(e.target.value)} maxLength={30}
            onKeyDown={e => e.key === 'Enter' && addMember()} autoFocus />
          <button className="btn btn-primary btn-xs" onClick={addMember} aria-label="Add member"><CheckIcon size={12} /></button>
          <button className="btn btn-ghost btn-xs" onClick={() => { setShowAddMember(false); setNewMember(''); }} aria-label="Cancel"><CloseIcon size={12} /></button>
        </span>
      ) : (
        <button className="pcard pcard-add" onClick={() => setShowAddMember(true)}>+ Add member</button>
      ))}
      </div>
    </div>
  );



  const editingExpense = editingExpenseId ? expenses?.find(e => e.id === editingExpenseId) : null;
  const hasTripTab = Boolean(Array.isArray(notes) && adapter?.addNote);

  const handleToggleMemberDone = async (memberId, nextDone) => {
    if (!adapter?.setMemberExpensesDone || !memberId || togglingDoneId) return;
    setTogglingDoneId(memberId);
    setError('');
    try {
      await adapter.setMemberExpensesDone(memberId, nextDone);
      if (refreshLedger) await Promise.resolve(refreshLedger());
    } catch (err) {
      setError(err.message);
    } finally {
      setTogglingDoneId(null);
    }
  };

  const submitQuickAdd = async (clearActorDone = false) => {
    const desc = qaDesc.trim();
    const amt = parseFloat(qaAmt);
    const payerId = actor?.id || members?.[0]?.id;
    if (!payerId || !desc || !Number.isFinite(amt) || amt <= 0 || qaMembers.length === 0) return;

    // Automatically apply head-of-household billing for any head subgroups included in qaMembers
    const activeHeadIds = (subgroups || [])
      .filter(sg => Array.isArray(sg.head_ids) && sg.head_ids.length > 0 && (sg.member_ids || []).some(mid => qaMembers.includes(mid)))
      .map(sg => sg.id);

    setQaSaving(true);
    setQaError('');
    setError('');
    try {
      const payload = {
        description: desc,
        amount: amt,
        payer_id: payerId,
        split_type: 'equal',
        split_among: qaMembers,
        date: new Date().toISOString().split('T')[0],
      };
      if (activeHeadIds.length > 0) payload.head_subgroup_ids = activeHeadIds;
      if (clearActorDone) payload.clear_actor_done = true;
      await adapter.addExpense(payload);
      setQaDesc('');
      setQaAmt('');
      setQaError('');
      setQaShowPicker(false);
      setQaExpanded(false);
      if (refreshLedger) refreshLedger();
    } catch (err) {
      setQaError(err.message);
    } finally {
      setQaSaving(false);
    }
  };

  const handleQuickAdd = async (ev) => {
    ev.preventDefault();
    const desc = qaDesc.trim();
    const amt = parseFloat(qaAmt);
    const missing = [];
    if (!desc) missing.push(t('exp.errDescRequired'));
    if (!Number.isFinite(amt) || amt <= 0) missing.push(t('exp.errAmountRequired', { symbol: getCurrencySymbol(baseCurrency) }));
    if (qaMembers.length === 0) missing.push(t('exp.errSplitAmongRequired'));
    if (missing.length > 0) {
      setQaError(missing.join(' · '));
      setQaExpanded(true);
      return;
    }
    if (isActorDirectlyDone && adapter?.setMemberExpensesDone) {
      setDoneExpensePrompt({
        onKeep: () => submitQuickAdd(false),
        onUncheck: () => submitQuickAdd(true),
      });
      return;
    }
    await submitQuickAdd(false);
  };

  const handleQuickMarkPaid = async (d) => {
    if (!adapter?.addSettlement) return;
    setError('');
    try {
      const payload = { from_id: d.from.id, to_id: d.to.id, amount: d.amount };
      if (isSettleConverting) {
        payload.settled_currency = settleTargetCurrency;
        payload.exchange_rate = parsedSettleRate;
        payload.settled_amount = Math.round(d.amount * parsedSettleRate * 100) / 100;
      }
      await adapter.addSettlement(payload);
      if (refreshLedger) refreshLedger();
    } catch (err) {
      setError(err.message);
    }
  };

  const pinnedNoteObj = (notes || []).find(n => n.pinned);
  const stayFilledForStrip = isStayFilled(info);
  const tripTravelCount = Array.isArray(info?.travel_plans) ? info.travel_plans.length : (info?.counts?.travel_plans || 0);
  const tripListCount = Array.isArray(info?.lists) ? info.lists.length : (info?.counts?.lists || 0);
  const tripNoteCount = Array.isArray(notes) ? notes.length : (info?.counts?.notes || 0);
  const hasTripContent = Boolean(
    pinnedNoteObj || stayFilledForStrip || tripTravelCount > 0 || tripListCount > 0 || tripNoteCount > 0
  );
  const tripStripSummary = (() => {
    if (pinnedNoteObj) {
      const firstRaw = (pinnedNoteObj.body || '').split('\n').map(l => l.trim()).find(Boolean) || '';
      const firstLine = stripNoteMarkdown(firstRaw);
      return pinnedNoteObj.title && firstLine ? `${pinnedNoteObj.title} · ${firstLine}` : (pinnedNoteObj.title || firstLine);
    }
    const parts = [];
    if (stayFilledForStrip) parts.push(t('trip.stripStay'));
    if (tripTravelCount > 0) parts.push(tripTravelCount === 1 ? t('trip.stripArrivalOne') : t('trip.stripArrivals', { count: tripTravelCount }));
    if (tripListCount > 0) parts.push(tripListCount === 1 ? t('trip.stripListOne') : t('trip.stripLists', { count: tripListCount }));
    if (tripNoteCount > 0) parts.push(tripNoteCount === 1 ? t('trip.stripNoteOne') : t('trip.stripNotes', { count: tripNoteCount }));
    return parts.length > 0 ? parts.join(' · ') : t('gp.tripInfoTitle');
  })();

  const qaAmtNum = parseFloat(qaAmt) || 0;
  const qaPerPerson = qaMembers.length > 0 && qaAmtNum > 0 ? qaAmtNum / qaMembers.length : 0;
  const qaActiveHeads = (subgroups || []).filter(
    sg => Array.isArray(sg.head_ids) && sg.head_ids.length > 0 && (sg.member_ids || []).some(mid => qaMembers.includes(mid))
  );
  const qaSummaryLabel = qaMembers.length === (members?.length || 0)
    ? t('gp.everyoneCount', { count: qaMembers.length })
    : qaMembers.length === 0
      ? t('gp.noneSelected')
      : qaMembers.map(id => members?.find(m => m.id === id)?.name).filter(Boolean).join(', ');

  return (
    <div className="shell-page">
      {/* Minimal Focused Top Bar */}
      <header className="shell-topbar">
        <div className="shell-topbar-left">
          {editingGroupName ? (
            <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <input
                className="form-input group-name-input"
                value={groupNameDraft}
                onChange={e => setGroupNameDraft(e.target.value)}
                maxLength={50}
                autoFocus
                aria-label="Group name"
                onKeyDown={e => {
                  if (e.key === 'Enter') saveGroupName();
                  if (e.key === 'Escape') setEditingGroupName(false);
                }}
              />
              <button className="btn btn-primary btn-xs" onClick={saveGroupName}>{t('common.save')}</button>
              <button className="btn btn-ghost btn-xs" onClick={() => setEditingGroupName(false)}>{t('common.cancel')}</button>
            </span>
          ) : (
            <>
              <h1 className="shell-title">{group?.name}</h1>
              {resolvedShareUrl ? (
                <button type="button" className="shell-code-pill" onClick={copyCode} title={t('gp.copyInvite')}>
                  {copied ? <><CheckIcon size={12} /><span>{t('gp.copiedLink')}</span></> : (shareUrlProp !== undefined ? t('gp.copyInvite') : group?.code)}
                </button>
              ) : (
                <span className="shell-code-pill" style={{ opacity: 0.7, cursor: 'default' }} title={t('gp.invitesPaused')}>
                  {t('gp.invitesPaused')}
                </span>
              )}
            </>
          )}
        </div>
        <div className="shell-topbar-right">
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
            onClick={() => { if (onSwitchIdentity) onSwitchIdentity(); else setTab('people'); }}
            title="Switch who you're viewing as"
          >
            <span className="member-dot" style={{ background: actor.color || members?.find(m => m.id === actor.id)?.color || '#666' }} />
            <span>{actor.name}</span>
          </button>
          <div className="shell-more-wrap" ref={moreMenuRef}>
            <button
              type="button"
              className="shell-pill-btn"
              aria-label="More options"
              aria-expanded={showMoreMenu}
              onClick={() => setShowMoreMenu(v => !v)}
            >
              <MoreHorizontalIcon size={16} />
            </button>
            {showMoreMenu && (
              <div className="shell-more-menu" role="menu" ref={moreMenuPanelRef}>
                <button
                  type="button"
                  className="shell-more-item"
                  onClick={() => { setTheme(th => (th === 'dark' ? 'light' : 'dark')); setShowMoreMenu(false); }}
                >
                  <span>{theme === 'dark' ? t('nav.light') : t('nav.dark')}</span>
                  <span style={{ opacity: 0.65, display: 'inline-flex' }}>{theme === 'dark' ? <SunIcon size={14} /> : <MoonIcon size={14} />}</span>
                </button>
                {onLeave && (
                  <button
                    type="button"
                    className="shell-more-item"
                    onClick={() => { setShowMoreMenu(false); onLeave(); }}
                  >
                    <span>{t('nav.home')}</span>
                  </button>
                )}
                {adapter.editMember && actor && (
                  <button
                    type="button"
                    className="shell-more-item"
                    onClick={() => { setShowMoreMenu(false); setShowProfileEdit(true); }}
                  >
                    <span>{t('gp.editMyProfile')}</span>
                  </button>
                )}
                {adapter.updateGroup && (
                  <button
                    type="button"
                    className="shell-more-item"
                    disabled={savingGroupName}
                    onClick={() => { setShowMoreMenu(false); startEditGroupName(); }}
                  >
                    <span>{t('gp.rename')}</span>
                  </button>
                )}
                {features.admin && isAdmin && adapter.updateGroupSettings && (
                  <button
                    type="button"
                    className="shell-more-item"
                    onClick={() => { setShowMoreMenu(false); setAccessError(''); setShowAccessModal(true); }}
                  >
                    <span>{t('gp.accessBtn')}</span>
                  </button>
                )}
                {features.admin && isAdmin && group?.can_delete !== false && (
                  <>
                    <div className="shell-more-divider" />
                    <button
                      type="button"
                      className="shell-more-item danger"
                      onClick={() => {
                        setShowMoreMenu(false);
                        askConfirm(t('admin.deleteGroup'), t('gp.deleteConfirmMsg', { name: group?.name }), async () => {
                          try { await adapter.deleteGroup(); if (onLeave) onLeave(); }
                          catch (err) { setError(err.message); }
                        }, t('admin.deleteGroup'), { destructive: true, showTrash: true });
                      }}
                    >
                      {t('admin.deleteGroup')}
                    </button>
                  </>
                )}
              </div>
            )}
          </div>
        </div>
      </header>

      {features.admin && isAdmin && group?.is_archived && (
        <div style={{
          padding: '10px 16px', margin: '0 0 12px',
          background: 'var(--red-dim)', border: '1px solid var(--red)',
          borderRadius: 'var(--radius-sm)', display: 'flex',
          justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap',
        }}>
          <span style={{ fontSize: '0.84rem', color: 'var(--red)', fontWeight: 600 }}>
            {t('gp.archivedBanner')}
          </span>
          {adapter.reopenGroup && (
            <button
              type="button"
              className="btn btn-primary btn-xs"
              style={{ width: 'auto' }}
              disabled={accessBusy}
              onClick={async () => {
                setAccessBusy(true);
                try { await adapter.reopenGroup(); if (onRefresh) onRefresh(); }
                catch (err) { setError(err.message); }
                finally { setAccessBusy(false); }
              }}
            >
              {group?.retention_mode === 'evergreen' ? t('admin.reopenEvergreen') : t('admin.reopen90')}
            </button>
          )}
        </div>
      )}

      {extraHeader}

      {/* Color-Coded Balance Header (Design B — Unified Segmented Action Capsule + Style 1 SVG icons) */}
      {(() => {
        const hasReadiness = Boolean(adapter?.setMemberExpensesDone) && readiness.phase !== 'empty';
        const doneCount = readiness.confirmedMembers.length;
        const totalTracked = readiness.trackedMembers.length;
        const actorDepEntry = actorMember
          ? readiness.coveredDependents.find(d => d.member.id === actorMember.id)
          : null;
        const actorToggleBusy = Boolean(actorMember && togglingDoneId === actorMember.id);
        const showAdaptiveDoneBtn = Boolean(
          hasReadiness && readiness.phase !== 'settled' && actorMember && !isActorDirectlyDone && !actorDepEntry?.headDone
        );

        let chipClass = '';
        let chipIcon = <ProgressRingIcon done={doneCount} total={totalTracked} size={13.5} />;
        let chipLabel = t('gp.readinessCollectingChip', { done: doneCount, total: totalTracked });
        if (readiness.phase === 'settled') {
          chipClass = 'is-settled';
          chipIcon = <FilledCheckCircleIcon size={13.5} />;
          chipLabel = t('gp.readinessAllSettled');
        } else if (readiness.phase === 'ready') {
          chipClass = 'is-ready';
          chipIcon = <CheckCircleIcon size={13.5} />;
          chipLabel = t('gp.readinessAllConfirmed');
        } else if (readiness.phase === 'ready_updated') {
          chipClass = 'is-updated';
          chipIcon = <RefreshIcon size={13.5} />;
          chipLabel = t('gp.readinessUpdated');
        } else if (readiness.phase === 'collecting_updated') {
          chipClass = 'is-updated';
          chipIcon = <RefreshIcon size={13.5} />;
          chipLabel = t('gp.readinessUpdatedCollecting', { done: doneCount, total: totalTracked });
        }

        const hasOpenAlerts = (pendingSettlements.length + disputedSettlements.length) > 0;
        const isSquareNoAlerts = Math.abs(actorBal) < 0.005 && !hasOpenAlerts;
        const handleSettleClick = () => {
          if (actorBal > 0.005 || (Math.abs(actorBal) < 0.005 && hasOpenAlerts)) {
            setTab('debts');
          } else if (adapter?.addSettlement) {
            setShowAddSettlement(true);
          } else {
            setTab('debts');
          }
        };
        const settleCtaLabel = isSquareNoAlerts ? t('gp.recordPayment') : t('gp.settleUp');
        const balStr = fmtSigned(actorBal);
        const balSizeClass =
          balStr.length >= 16 ? 'is-xs'
            : balStr.length >= 12 ? 'is-sm'
              : balStr.length >= 9 ? 'is-md'
                : '';

        return (
          <section className={`shell-balance-header ${actorBal > 0.005 ? 'is-owed' : actorBal < -0.005 ? 'is-owe' : 'is-square'}`}>
            <div className={`shell-balance-top${showAdaptiveDoneBtn ? ' has-capsule' : ''}`}>
              <div className="shell-balance-left">
                <div className="shell-balance-label">
                  {actorBal > 0.005 ? t('gp.youAreOwed') : actorBal < -0.005 ? t('gp.youOwe') : t('gp.allSquare')}
                </div>
                <div className={`shell-balance-amt ${actorBal > 0.005 ? 'balance-positive' : actorBal < -0.005 ? 'balance-negative' : 'balance-zero'}${balSizeClass ? ` ${balSizeClass}` : ''}`}>
                  {balStr}
                </div>
              </div>
              {showAdaptiveDoneBtn ? (
                <div className="shell-action-capsule">
                  <button
                    type="button"
                    className="shell-seg-done"
                    data-testid="actor-done-toggle"
                    disabled={actorToggleBusy}
                    aria-pressed={false}
                    onClick={() => handleToggleMemberDone(actorMember.id, true)}
                  >
                    <CheckCircleIcon size={13} />
                    <span>{t('gp.readinessDoneAdding')}</span>
                  </button>
                  <button
                    type="button"
                    className={Math.abs(actorBal) < 0.005 ? 'shell-seg-settle is-secondary' : 'shell-seg-settle'}
                    onClick={handleSettleClick}
                  >
                    {settleCtaLabel}
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  className={`btn btn-sm shell-settle-solo ${Math.abs(actorBal) < 0.005 ? 'btn-secondary' : 'btn-primary'}`}
                  onClick={handleSettleClick}
                >
                  {settleCtaLabel}
                </button>
              )}
            </div>

            <div className="shell-balance-sub">
              <span>{t('gp.balanceSub', { total: fmtMoney(totalSpent), count: members?.length || 0 })}</span>
              {hasReadiness && (
                <span data-testid="settlement-readiness-bar" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <span className="shell-sub-dot" aria-hidden="true">·</span>
                  <button
                    type="button"
                    className={`shell-readiness-link ${chipClass}`}
                    data-testid="readiness-status-btn"
                    aria-expanded={showReadinessPanel}
                    onClick={() => setShowReadinessPanel(true)}
                  >
                    {chipIcon}
                    <span>{chipLabel}</span>
                    <ChevronDownIcon size={11} className="shell-readiness-chev" />
                  </button>
                </span>
              )}
            </div>
          </section>
        );
      })()}

      {/* Unified Sticky Symmetric Navigation Pill (same on desktop & mobile) */}
      <nav className="shell-dock-sticky" aria-label="Primary navigation">
        <div className="shell-dock-sticky-inner">
          <button
            type="button"
            className={`shell-dock-tab ${tab === 'expenses' ? 'active' : ''}`}
            onClick={() => setTab('expenses')}
          >
            {t('gp.dockActivity')}
          </button>
          <button
            type="button"
            className={`shell-dock-tab ${tab === 'debts' ? 'active' : ''}`}
            onClick={() => setTab('debts')}
          >
            {t('gp.dockSettle')}{(pendingSettlements.length + disputedSettlements.length) > 0 ? ` (${pendingSettlements.length + disputedSettlements.length})` : ''}
          </button>
          <button
            type="button"
            className="shell-dock-plus shell-dock-plus-inline"
            aria-label={t('gp.addExpense')}
            title={t('gp.addExpense')}
            onClick={() => { setEditingExpenseId(null); setDuplicateExpenseId(null); setAddExpenseDraft(null); setShowAddExpense(true); }}
          >
            +
          </button>
          <button
            type="button"
            className={`shell-dock-tab ${tab === 'people' ? 'active' : ''}`}
            onClick={() => setTab('people')}
          >
            {t('gp.dockPeople')}
          </button>
          {hasTripTab && (
            <button
              type="button"
              className={`shell-dock-tab ${tab === 'trip' ? 'active' : ''}`}
              onClick={() => setTab('trip')}
            >
              {t('gp.dockTrip')}
            </button>
          )}
        </div>
      </nav>

      {/* Slim Warm-Tinted Trip Info Strip (shown only when a note is pinned) */}
      {hasTripTab && tab !== 'trip' && Boolean(pinnedNoteObj) && (
        <button type="button" className="shell-trip-strip" aria-label={t('gp.tripInfoTitle')} onClick={() => setTab('trip')}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, flex: 1 }}>
            <span className="shell-trip-badge">{t('gp.tripInfoTag')}</span>
            <span style={{ fontSize: '0.8rem', fontWeight: 600, color: 'var(--text)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {pinnedNoteObj.title || tripStripSummary}
            </span>
          </div>
          <span style={{ fontSize: '0.76rem', fontWeight: 600, color: 'var(--amber-text)', flexShrink: 0 }}>{t('gp.openArrow')}</span>
        </button>
      )}

      {tab !== 'debts' && disputedSettlements.length > 0 && (
        <div
          role="alert"
          data-testid="disputed-settlements-banner"
          style={{
            padding: '9px 14px', margin: '0 0 12px',
            background: 'rgba(217, 119, 6, 0.10)', border: '1px solid rgba(217, 119, 6, 0.45)',
            borderRadius: 'var(--radius-sm)', display: 'flex',
            justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap',
          }}
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4, flex: 1, minWidth: 0 }}>
            <span className="shell-banner-msg" style={{ fontSize: '0.8rem', color: 'var(--amber-text)', fontWeight: 600 }}>
              <AlertTriangleIcon size={14} />
              <span>{t('gp.disputedBanner', { count: disputedSettlements.length, total: fmtMoney(disputedTotal) })}</span>
            </span>
            {pendingSettlements.length > 0 && (
              <span className="shell-banner-msg" style={{ fontSize: '0.76rem', color: 'var(--text-dim)', fontWeight: 500 }}>
                <ClockIcon size={13} />
                <span>{t('gp.unconfirmedBanner', { count: pendingSettlements.length, total: fmtMoney(pendingTotal) })}</span>
              </span>
            )}
          </div>
          <button
            type="button"
            className="btn btn-secondary btn-xs"
            style={{ width: 'auto', flexShrink: 0 }}
            onClick={() => setTab('debts')}
          >
            {t('gp.unconfirmedBannerBtn')}
          </button>
        </div>
      )}

      {tab !== 'debts' && disputedSettlements.length === 0 && pendingSettlements.length > 0 && (
        <div
          role="status"
          data-testid="unconfirmed-settlements-banner"
          style={{
            padding: '9px 14px', margin: '0 0 12px',
            background: 'var(--surface2)', border: '1px solid var(--border)',
            borderRadius: 'var(--radius-sm)', display: 'flex',
            justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap',
          }}
        >
          <span className="shell-banner-msg" style={{ fontSize: '0.8rem', color: 'var(--text-dim)', fontWeight: 500, flex: 1, minWidth: 0 }}>
            <ClockIcon size={14} />
            <span>{t('gp.unconfirmedBanner', { count: pendingSettlements.length, total: fmtMoney(pendingTotal) })}</span>
          </span>
          <button
            type="button"
            className="btn btn-secondary btn-xs"
            style={{ width: 'auto', flexShrink: 0 }}
            onClick={() => setTab('debts')}
          >
            {t('gp.unconfirmedBannerBtn')}
          </button>
        </div>
      )}

      {error && <div className="error" style={{ margin: '0 0 12px' }}>{error}</div>}

      {/* ═══════════════ ACTIVITY TAB ═══════════════ */}
      {tab === 'expenses' && (
        <div className="tab-panel" key="expenses-panel">
          {/* Compact Accent-Coded Quick Add */}
          <form className="shell-quick-add" onSubmit={handleQuickAdd} noValidate>
            <div className="shell-quick-add-row">
              <input
                className="shell-qa-input"
                placeholder={t('gp.quickAddPlaceholder')}
                value={qaDesc}
                onFocus={() => setQaExpanded(true)}
                onChange={e => { setQaDesc(e.target.value); if (qaError) setQaError(''); }}
                maxLength={200}
              />
              <input
                ref={qaAmtRef}
                className="shell-qa-amt"
                type="number"
                inputMode="decimal"
                step="0.01"
                min="0.01"
                placeholder={`${getCurrencySymbol(baseCurrency)}0.00`}
                value={qaAmt}
                onFocus={() => setQaExpanded(true)}
                onChange={e => { setQaAmt(e.target.value); if (qaError) setQaError(''); }}
              />
              <button
                type="submit"
                className="btn btn-primary btn-xs"
                style={{ width: 'auto', padding: '7px 14px', borderRadius: 10 }}
                disabled={qaSaving}
              >
                {qaSaving ? t('gp.adding') : t('gp.addBtn')}
              </button>
            </div>
            {qaError && (
              <div className="error" role="alert" style={{ margin: '8px 0 0', padding: '7px 10px', fontSize: '0.78rem' }}>
                {qaError}
              </div>
            )}
            {(qaExpanded || qaDesc || qaAmt || qaShowPicker) && (
              <div className="shell-qa-confirm">
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  <span style={{ color: 'var(--text-muted)' }}>{t('gp.splitAmong')}</span>
                  <button
                    type="button"
                    onClick={() => setQaShowPicker(v => !v)}
                    style={{
                      border: 'none', borderRadius: '999px', padding: '2px 10px', cursor: 'pointer',
                      background: 'var(--accent-soft)', color: 'var(--accent-text)', fontWeight: 600, fontSize: '0.74rem',
                      display: 'inline-flex', alignItems: 'center', gap: 4,
                    }}
                  >
                    <span>{qaSummaryLabel}</span>
                    <ChevronDownIcon size={11} className={qaShowPicker ? 'chev-rot-up' : ''} />
                  </button>
                  {qaPerPerson > 0 && (
                    <span style={{ color: 'var(--text-dim)', fontVariantNumeric: 'tabular-nums' }}>
                      ({t('gp.perEach', { amount: fmtMoney(qaPerPerson) })}{qaActiveHeads.length > 0 ? ` · ${t('gp.rolledUp', { names: qaActiveHeads.map(sg => sg.label).join(', ') })}` : ''})
                    </span>
                  )}
                </div>
                <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', alignItems: 'center' }}>
                  <button
                    type="button"
                    className="btn btn-ghost btn-xs"
                    style={{ padding: '2px 8px', fontSize: '0.7rem', borderRadius: '999px', background: 'var(--surface2)' }}
                    onClick={() => { setQaMembers((members || []).map(m => m.id)); setQaShowPicker(true); if (qaError) setQaError(''); }}
                  >
                    {t('gp.all')}
                  </button>
                  {(subgroups || []).map(sg => (
                    <button
                      key={sg.id}
                      type="button"
                      className="btn btn-ghost btn-xs"
                      style={{ padding: '2px 8px', fontSize: '0.7rem', borderRadius: '999px', background: 'var(--surface2)' }}
                      onClick={() => {
                        const valid = (sg.member_ids || []).filter(id => members?.some(m => m.id === id));
                        if (valid.length > 0) setQaMembers(valid);
                        setQaShowPicker(true);
                        if (qaError) setQaError('');
                      }}
                    >
                      {sg.label}
                    </button>
                  ))}
                  <button
                    type="button"
                    className="btn btn-secondary btn-xs"
                    style={{ width: 'auto', padding: '3px 9px', fontSize: '0.7rem', borderRadius: '999px' }}
                    onClick={() => {
                      setEditingExpenseId(null);
                      setDuplicateExpenseId(null);
                      setQaError('');
                      setAddExpenseDraft({
                        description: qaDesc,
                        amount: qaAmt,
                        splitAmong: qaMembers,
                      });
                      setShowAddExpense(true);
                    }}
                  >
                    {t('gp.itemizedMore')}
                  </button>
                </div>
              </div>
            )}
            {qaShowPicker && (
              <div className="member-chips" style={{ marginTop: 8 }}>
                {(members || []).map(m => {
                  const sel = qaMembers.includes(m.id);
                  return (
                    <span
                      key={m.id}
                      className={`member-chip ${sel ? 'selected' : ''}`}
                      style={{
                        padding: '4px 10px', fontSize: '0.76rem',
                        background: sel ? m.color + '20' : 'var(--surface2)',
                        borderColor: sel ? m.color : 'var(--border)',
                      }}
                      onClick={() => {
                        setQaMembers(prev => prev.includes(m.id) ? prev.filter(id => id !== m.id) : [...prev, m.id]);
                        if (qaError) setQaError('');
                      }}
                    >
                      <span className="member-dot" style={{ background: m.color }} />
                      {m.name}
                    </span>
                  );
                })}
              </div>
            )}
          </form>

          {/* Sub-View Tabs (Expenses | Summary | History) */}
          <div className="sub-tabs-row">
            <div className="sub-tabs" role="tablist" aria-label="Activity views">
              <button
                type="button"
                role="tab"
                aria-selected={activitySub === 'list'}
                className={activitySub === 'list' ? 'active' : ''}
                onClick={() => setActivitySub('list')}
              >
                {t('gp.tabExpenses', { count: (expenses || []).length })}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activitySub === 'summary'}
                className={activitySub === 'summary' ? 'active' : ''}
                onClick={() => setActivitySub('summary')}
              >
                {t('gp.tabSummary')}
              </button>
              {features.auditLog && (
                <button
                  type="button"
                  role="tab"
                  aria-selected={activitySub === 'history'}
                  className={activitySub === 'history' ? 'active' : ''}
                  onClick={() => setActivitySub('history')}
                >
                  {t('gp.tabHistory')}
                </button>
              )}
            </div>
            {activitySub === 'summary' && (
              <button type="button" className="btn btn-secondary btn-xs" style={{ width: 'auto' }} onClick={exportExpensesCsv} disabled={(expenses || []).length === 0}>
                {t('gp.exportCsv')}
              </button>
            )}
          </div>

          {activitySub === 'list' && (
            <div className="shell-card" style={{ padding: 0 }}>
              {features.searchFilter && (expenses || []).length > 0 && (
                <div className="shell-list-toolbar">
                  <div className="shell-search-wrap">
                    <span className="shell-search-icon" aria-hidden="true"><SearchIcon size={14} /></span>
                    <input
                      className="shell-search-input"
                      placeholder={t('gp.searchExpenses')}
                      value={searchQuery}
                      onChange={e => setSearchQuery(e.target.value)}
                    />
                    {searchQuery && (
                      <button
                        type="button"
                        className="shell-search-clear"
                        aria-label={t('gp.clear')}
                        onClick={() => setSearchQuery('')}
                      >
                        <CloseIcon size={12} />
                      </button>
                    )}
                  </div>
                  <div className="shell-filter-row">
                    <button type="button" className={`btn btn-xs ${activeFilters.mine ? 'btn-primary' : 'btn-secondary'}`}
                      onClick={() => setActiveFilters(f => ({ ...f, mine: !f.mine }))}
                      style={{ padding: '3px 10px', fontSize: '0.72rem', borderRadius: '999px', width: 'auto', gap: 4 }}>
                      {activeFilters.mine && <CheckIcon size={12} />}
                      <span>{t('gp.myExpenses')}</span>
                    </button>
                    <button type="button" className={`btn btn-xs ${activeFilters.recent30 ? 'btn-primary' : 'btn-secondary'}`}
                      onClick={() => setActiveFilters(f => ({ ...f, recent30: !f.recent30 }))}
                      style={{ padding: '3px 10px', fontSize: '0.72rem', borderRadius: '999px', width: 'auto', gap: 4 }}>
                      {activeFilters.recent30 && <CheckIcon size={12} />}
                      <span>{t('gp.last30Days')}</span>
                    </button>
                    {Object.entries(CATEGORY_MAP).map(([key]) => {
                      const catExps = (expenses || []).filter(e => e.category === key);
                      if (catExps.length === 0) return null;
                      const isActive = filterCategory === key;
                      return (
                        <button type="button" key={key} className={`btn btn-xs ${isActive ? 'btn-primary' : 'btn-secondary'}`}
                          onClick={() => setFilterCategory(isActive ? null : key)}
                          style={{ padding: '3px 10px', fontSize: '0.72rem', borderRadius: '999px', width: 'auto', gap: 4 }}>
                          <CategoryIcon category={key} size={12} />
                          <span>{t(`cat.${key}`)} ({catExps.length})</span>
                        </button>
                      );
                    })}
                    {(searchQuery || filterCategory || activeFilters.mine || activeFilters.recent30) && (
                      <button type="button" className="btn btn-ghost btn-xs" style={{ padding: '3px 8px', fontSize: '0.72rem', width: 'auto' }}
                        onClick={() => { setSearchQuery(''); setFilterCategory(null); setActiveFilters({ mine: false, recent30: false }); }}>
                        {t('gp.clear')}
                      </button>
                    )}
                  </div>
                </div>
              )}

              {filteredExpenses.length === 0 ? (
                <div className="empty-state" style={{ margin: '24px 0' }}>
                  <p>{(expenses || []).length === 0 ? t('gp.noExpensesYet') : t('gp.noMatchingExpenses')}</p>
                  {(expenses || []).length === 0 && <p style={{ fontSize: '0.82rem', color: 'var(--text-muted)' }}>{t('gp.noExpensesHint')}</p>}
                </div>
              ) : (
                <>
                  {filteredExpenses.map((e, idx) => {
                    const isExpanded = expandedExpenseId === e.id;
                    const rawSplitType = getExpenseSplitType(e);
                    const splitKey = `split.${rawSplitType}`;
                    const splitTranslated = t(splitKey);
                    const splitTypeLabel = splitTranslated === splitKey ? rawSplitType : splitTranslated;
                    const catObj = e.category ? CATEGORY_MAP[e.category] : null;
                    const catColor = catObj?.color || '#64748b';
                    const catInitial = (catObj?.label || e.description || '?').replace(/^[^\w]+/, '').slice(0, 1).toUpperCase() || '$';
                    const actorSplit = actor ? (e.splits || []).find(s => (s.member_id || s.memberId) === actor.id) : null;
                    const shortDate = (() => {
                      if (!e.date) return '';
                      const today = new Date().toISOString().split('T')[0];
                      if (e.date === today) return t('gp.today');
                      const d = new Date(e.date + 'T12:00:00');
                      return Number.isNaN(d.getTime()) ? e.date : d.toLocaleDateString(lang === 'zh' ? 'zh-CN' : 'en-US', { month: 'short', day: 'numeric' });
                    })();
                    let payersData = null;
                    if (getExpensePayerIsMulti(e) && e.payers_data) {
                      try { payersData = typeof e.payers_data === 'string' ? JSON.parse(e.payers_data) : e.payers_data; } catch (_) { payersData = null; }
                    }
                    return (
                    <div key={e.id} style={{ borderTop: idx > 0 ? '1px solid var(--border)' : 'none' }}>
                      <div
                        style={{
                          display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12,
                          padding: '12px 16px', cursor: 'pointer',
                          background: isExpanded ? 'var(--surface2)' : 'transparent',
                        }}
                        onClick={() => setExpandedExpenseId(prev => prev === e.id ? null : e.id)}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0, flex: 1 }}>
                          <span className="shell-cat-circle" style={{ background: `color-mix(in srgb, ${catColor} 14%, transparent)`, color: catColor }}>
                            {e.category && CATEGORY_MAP[e.category] ? <CategoryIcon category={e.category} size={17} /> : catInitial}
                          </span>
                          <div style={{ minWidth: 0, flex: 1 }}>
                            <div style={{ fontSize: '0.9rem', fontWeight: 600, color: 'var(--text)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                              {e.description}
                            </div>
                            <div style={{ fontSize: '0.76rem', color: 'var(--text-dim)', marginTop: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                              {getExpensePayerIsMulti(e) ? e.payer_name : getExpensePayerName(e)} · {splitTypeLabel} · {shortDate}
                              {e.attachment_count > 0 ? ` · ${t('gp.receiptBadge')}` : ''}
                            </div>
                          </div>
                        </div>
                        <div style={{ textAlign: 'right', flexShrink: 0, fontVariantNumeric: 'tabular-nums' }}>
                          <div style={{ fontSize: '0.9rem', fontWeight: 700, fontFamily: 'var(--font-mono)', color: 'var(--text)' }}>
                            {fmtMoney(e.amount)}
                          </div>
                          {e.currency && e.currency !== baseCurrency && e.original_amount != null && (
                            <div style={{ fontSize: '0.68rem', color: 'var(--text-muted)', fontFamily: 'var(--font-mono)' }}>
                              {formatMoney(e.original_amount, e.currency)}
                              {e.exchange_rate ? ` · @${Number(e.exchange_rate).toFixed(4).replace(/\.?0+$/, '')}` : ''}
                            </div>
                          )}
                          {actorSplit && (
                            <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)', fontFamily: 'var(--font-mono)' }}>
                              {t('gp.youShare', { amount: fmtMoney(actorSplit.share || 0) })}
                            </div>
                          )}
                        </div>
                      </div>
                      {isExpanded && (
                        <div style={{ padding: '0 16px 14px' }}>
                          <div style={{ background: 'var(--surface2)', border: '1px solid var(--border)', borderRadius: 12, padding: '10px 12px' }}>
                          {e.category && (
                            <div className="expense-detail-row">
                              <span className="expense-detail-label">{t('exp.category')}</span>
                              <span style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 4,
                                fontSize: '0.68rem',
                                fontWeight: 600,
                                color: CATEGORY_MAP[e.category]?.color || 'var(--text-muted)',
                                background: `color-mix(in srgb, ${CATEGORY_MAP[e.category]?.color || 'var(--text-muted)'} 14%, transparent)`,
                                padding: '1px 8px',
                                borderRadius: 'var(--radius-full)',
                              }}>
                                <CategoryIcon category={e.category} size={12} />
                                <span>
                                  {(() => {
                                    const ck = `cat.${e.category}`;
                                    const ct = t(ck);
                                    return ct === ck ? (CATEGORY_MAP[e.category]?.label || e.category) : ct;
                                  })()}
                                </span>
                              </span>
                            </div>
                          )}
                          {e.splits && e.splits.length > 0 && (
                            <div className="expense-detail-section">
                              <div className="expense-detail-label">{t('gp.splitBreakdown')}</div>
                              {e.splits.map((s, si) => {
                                const member = members?.find(m => m.id === (s.member_id || s.memberId));
                                const memberColor = member?.color || '#999';
                                const memberName = s.member_name || s.memberName || member?.name || '?';
                                return (
                                  <div key={si} className="expense-detail-row">
                                    <span className="expense-detail-name">
                                      <span className="member-dot" style={{ background: memberColor }} />
                                      {memberName}
                                    </span>
                                    <span className="expense-detail-share">{fmtMoney(s.share ?? 0)}</span>
                                  </div>
                                );
                              })}
                            </div>
                          )}
                          {getExpenseSplitType(e) === 'shares' && e.shares_data && (() => {
                            try {
                              const sd = typeof e.shares_data === 'string' ? JSON.parse(e.shares_data) : e.shares_data;
                              const entries = Object.entries(sd || {}).filter(([k]) => !k.startsWith('_'));
                              if (entries.length === 0) return null;
                              return (
                                <div className="expense-detail-section">
                                  <div className="expense-detail-label">{t('gp.weights')}</div>
                                  {entries.map(([mid, w]) => {
                                    const member = members?.find(m => m.id === mid);
                                    return (
                                      <div key={mid} className="expense-detail-row">
                                        <span className="expense-detail-name">
                                          <span className="member-dot" style={{ background: member?.color || '#999' }} />
                                          {member?.name || t('gp.unknownMember')}
                                        </span>
                                        <span className="expense-detail-share">×{String(w)}</span>
                                      </div>
                                    );
                                  })}
                                </div>
                              );
                            } catch (_) { return null; }
                          })()}
                          {payersData && Array.isArray(payersData) && payersData.length > 1 && (
                            <div className="expense-detail-section">
                              <div className="expense-detail-label">{t('gp.multiPayer')}</div>
                              {payersData.map((p, pi) => {
                                const member = members?.find(m => m.id === (p.member_id || p.memberId || p.id));
                                const memberColor = member?.color || '#999';
                                const memberName = p.name || member?.name || '?';
                                return (
                                  <div key={pi} className="expense-detail-row">
                                    <span className="expense-detail-name">
                                      <span className="member-dot" style={{ background: memberColor }} />
                                      {memberName}
                                    </span>
                                    <span className="expense-detail-share">{fmtMoney(p.amount ?? 0)}</span>
                                  </div>
                                );
                              })}
                            </div>
                          )}
                          {getExpenseSplitType(e) === 'nights' && e.nights_data && (
                            <div className="expense-detail-section">
                              <div className="expense-detail-label">{t('gp.nightsTitle')}</div>
                              <div style={{ fontSize: '0.72rem', color: 'var(--text-dim)', lineHeight: 1.5 }}>
                                {(() => {
                                  try {
                                    const nd = typeof e.nights_data === 'string' ? JSON.parse(e.nights_data) : e.nights_data;
                                    const fmtNightLbl = (lbl) => (typeof lbl === 'string' && lbl.startsWith('Night ') ? t('exp.nightN', { n: lbl.slice(6) }) : lbl);
                                    if (Array.isArray(nd)) {
                                      // Legacy {date, count} rows
                                      return nd.map((n, ni) => {
                                        const c = n.count || 1;
                                        return (
                                          <div key={ni} className="expense-detail-row">
                                            <span className="expense-detail-name">{n.date || n.night}</span>
                                            <span className="expense-detail-share">{t(c === 1 ? 'gp.nightsCountLabel' : 'gp.nightsCountPlural', { count: c })}</span>
                                          </div>
                                        );
                                      });
                                    }
                                    // Stored shape: { [memberId]: [night labels], _num_nights, _mode, _calc }
                                    const numNights = nd._num_nights || 0;
                                    const calc = nd._calc || 'proportional';
                                    return (
                                      <div>
                                        <div style={{ marginBottom: 6 }}>
                                          {numNights > 0 && `${t(numNights === 1 ? 'gp.nightsCountLabel' : 'gp.nightsCountPlural', { count: numNights })} · `}
                                          {calc === 'daily' ? t('gp.nightsCalcDaily') : t('gp.nightsCalcProportional')}
                                        </div>
                                        {Object.entries(nd).filter(([k]) => !k.startsWith('_')).map(([mid, labels]) => {
                                          const member = members?.find(m => m.id === mid);
                                          const list = Array.isArray(labels) ? labels : [];
                                          return (
                                            <div key={mid} className="expense-detail-row">
                                              <span className="expense-detail-name">
                                                <span className="member-dot" style={{ background: member?.color || '#999' }} />
                                                {member?.name || '?'}
                                              </span>
                                              <span className="expense-detail-share">
                                                {list.length > 0 ? `${t(list.length === 1 ? 'gp.nightsCountLabel' : 'gp.nightsCountPlural', { count: list.length })} (${list.map(fmtNightLbl).join(', ')})` : '—'}
                                              </span>
                                            </div>
                                          );
                                        })}
                                      </div>
                                    );
                                  } catch (_) { return null; }
                                })()}
                              </div>
                            </div>
                          )}
                          {e.split_type === 'itemized' && e.itemized_data && (() => {
                            try {
                              const parsed = typeof e.itemized_data === 'string' ? JSON.parse(e.itemized_data) : e.itemized_data;
                              const items = parsed?.items || {};
                              const shared = Array.isArray(parsed?.shared_items) ? parsed.shared_items : [];
                              const itemsSub = Object.values(items).reduce((s, v) => s + (Number(v) || 0), 0);
                              const sharedSub = shared.reduce((s, si) => s + (Number(si.amount) || 0), 0);
                              const subtotal = itemsSub + sharedSub;
                              const itemCur = e.currency || baseCurrency;
                              const taxIsAmt = parsed.tax_mode === 'amt' ||
                                (parsed.tax_mode === undefined && parsed.tax_amount !== undefined && parsed.tax_rate === undefined);
                              const tipIsAmt = parsed.tip_mode === 'amt' ||
                                (parsed.tip_mode === undefined && parsed.tip_amount !== undefined && parsed.tip_rate === undefined);
                              const taxAmtVal = Number(parsed.tax_amount || 0);
                              const tipAmtVal = Number(parsed.tip_amount || 0);
                              const billTotal = Number(e.original_amount ?? e.amount) || 0;
                              const implied = Math.round((billTotal - subtotal) * 100) / 100;
                              const showImplied = taxIsAmt && tipIsAmt && taxAmtVal === 0 && tipAmtVal === 0 && implied >= 0.01;
                              const taxStr = taxIsAmt
                                ? t('gp.taxAmt', { amount: formatMoney(taxAmtVal, itemCur) })
                                : t('gp.taxRate', { rate: Number(parsed.tax_rate || 0) });
                              const tipStr = tipIsAmt
                                ? t('gp.tipAmt', { amount: formatMoney(tipAmtVal, itemCur) })
                                : t('gp.tipRate', { rate: Number(parsed.tip_rate || 0) });
                              return (
                                <div className="expense-detail-section">
                                  <div className="expense-detail-label">
                                    {showImplied
                                      ? <>{t('gp.itemizedTitle')} · {t('gp.taxTipFromBill', { amount: formatMoney(implied, itemCur) })} {t('gp.subtotalParen', { amount: formatMoney(subtotal, itemCur) })}</>
                                      : <>{t('gp.itemizedTitle')} · {taxStr} · {tipStr} {t('gp.subtotalParen', { amount: formatMoney(subtotal, itemCur) })}</>}
                                  </div>
                                  {Object.entries(items).map(([mid, preTax]) => {
                                    const member = members?.find(m => m.id === mid);
                                    return (
                                      <div key={mid} className="expense-detail-row">
                                        <span className="expense-detail-name">
                                          <span className="member-dot" style={{ background: member?.color || '#999' }} />
                                          {member?.name || '?'}
                                        </span>
                                        <span className="expense-detail-share">{t('gp.preTax', { amount: formatMoney(Number(preTax), itemCur) })}</span>
                                      </div>
                                    );
                                  })}
                                  {shared.map((si, idx) => {
                                    const names = (si.member_ids || []).map(id => members?.find(m => m.id === id)?.name).filter(Boolean).join(', ');
                                    return (
                                      <div key={`shared-${idx}`} className="expense-detail-row">
                                        <span className="expense-detail-name" style={{ color: 'var(--text-dim)' }}>
                                          {t('gp.sharedPrefix', { label: si.label || t('gp.sharedItemDefault') })}{names ? ` (${names})` : ''}
                                        </span>
                                        <span className="expense-detail-share">{formatMoney(Number(si.amount || 0), itemCur)}</span>
                                      </div>
                                    );
                                  })}
                                </div>
                              );
                            } catch { return null; }
                          })()}
                          {e.subgroup_data && (() => {
                            try {
                              const parsed = typeof e.subgroup_data === 'string' ? JSON.parse(e.subgroup_data) : e.subgroup_data;
                              const sgs = Array.isArray(parsed?.subgroups) ? parsed.subgroups : [];
                              if (sgs.length === 0) return null;
                              return (
                                <div className="expense-detail-section">
                                  <div className="expense-detail-label">{t('gp.subgroupBilling')}</div>
                                  {sgs.map(sg => {
                                    const headNames = (sg.head_ids || []).map(hid => members?.find(m => m.id === hid)?.name || '?').join(', ');
                                    return (
                                      <div key={sg.id} className="expense-detail-row">
                                        <span className="expense-detail-name">{sg.label}</span>
                                        <span className="expense-detail-share">{t('gp.billedTo', { names: headNames })}</span>
                                      </div>
                                    );
                                  })}
                                </div>
                              );
                            } catch { return null; }
                          })()}
                          {e.notes && (
                            <div className="expense-detail-section">
                              <div className="expense-detail-label">{t('exp.notes')}</div>
                              <div className="expense-detail-notes">{e.notes}</div>
                            </div>
                          )}
                          {e.attachment_count > 0 && (
                            <div className="expense-detail-section" onClick={(ev) => ev.stopPropagation()}>
                              <div className="expense-detail-label inline-icon" style={{ gap: 4 }}><PaperclipIcon size={12} /><span>{t('gp.attachmentsCount', { count: e.attachment_count })}</span></div>
                              {features.attachments && AttachmentManager && (
                                <AttachmentManager {...attachmentProps} expenseId={e.id} readOnly />
                              )}
                            </div>
                          )}
                          <div className="expense-actions-expanded" style={{ gap: 8, marginTop: 8 }}>
                            <button className="btn btn-secondary btn-xs" style={{ width: 'auto' }} onClick={(ev) => { ev.stopPropagation(); setDuplicateExpenseId(null); setAddExpenseDraft(null); setEditingExpenseId(e.id); setShowAddExpense(true); }}>{t('common.edit')}</button>
                            <button className="btn btn-secondary btn-xs" style={{ width: 'auto' }} onClick={(ev) => { ev.stopPropagation(); setEditingExpenseId(null); setAddExpenseDraft(null); setDuplicateExpenseId(e.id); setShowAddExpense(true); }}>{t('gp.duplicate')}</button>
                            <button className="btn btn-xs btn-danger-pill" style={{ marginLeft: 'auto' }} onClick={(ev) => { ev.stopPropagation(); deleteExpense(e.id); }}>{t('common.delete')}</button>
                          </div>
                          </div>
                        </div>
                      )}
                    </div>
                    );
                  })}
                </>
              )}
            </div>
          )}

          {activitySub === 'summary' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div className="shell-card" style={{ padding: 16 }}>
                <div className="card-title">{t('gp.categoryBreakdown')}</div>
                {tripSummary.categories.length === 0 ? (
                  <div className="empty-state" style={{ padding: '18px 0' }}><p>{t('gp.noExpensesYet')}</p></div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                    {tripSummary.categories.map(cat => (
                      <div key={cat.key}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.84rem', marginBottom: 4 }}>
                          <span className="inline-icon" style={{ fontWeight: 500, gap: 6 }}>
                            <span style={{ color: cat.color, display: 'inline-flex' }}><CategoryIcon category={cat.key} size={13} /></span>
                            <span>{(() => {
                              const ck = `cat.${cat.key}`;
                              const ct = t(ck);
                              return ct === ck ? cat.label : ct;
                            })()}</span>
                          </span>
                          <span style={{ fontVariantNumeric: 'tabular-nums', color: 'var(--text-dim)' }}>
                            <strong style={{ color: 'var(--text)' }}>{fmtMoney(cat.total)}</strong> ({cat.pct.toFixed(0)}%)
                          </span>
                        </div>
                        <div style={{ height: 6, borderRadius: 999, background: 'var(--surface2)', overflow: 'hidden' }}>
                          <div style={{ width: `${Math.max(2, cat.pct)}%`, height: '100%', background: cat.color, borderRadius: 999 }} />
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="shell-card" style={{ padding: 16 }}>
                <div className="card-title">{t('gp.perPersonSummary')}</div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {tripSummary.people.map(p => (
                    <div key={p.id} style={{
                      display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8,
                      paddingBottom: 8, borderBottom: '1px solid var(--border)', fontSize: '0.84rem',
                    }}>
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontWeight: 600, display: 'flex', alignItems: 'center', gap: 6 }}>
                          <span className="member-dot" style={{ background: p.color }} />
                          <span>{p.name}</span>
                          {coveredByHead[p.id] && (
                            <span style={{ fontSize: '0.68rem', color: 'var(--text-muted)', fontWeight: 400 }}>
                              ({t('gp.billedTo', { names: coveredByHead[p.id] })})
                            </span>
                          )}
                        </div>
                        <div style={{ fontSize: '0.74rem', color: 'var(--text-dim)', marginTop: 2 }}>
                          {t('gp.paidVsShare', { paid: fmtMoney(p.paid), share: fmtMoney(p.share) })}
                        </div>
                      </div>
                      <div className={p.net > 0.005 ? 'balance-positive' : p.net < -0.005 ? 'balance-negative' : 'balance-zero'} style={{ fontWeight: 700, fontVariantNumeric: 'tabular-nums', flexShrink: 0 }}>
                        {fmtSigned(p.net)}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          {activitySub === 'history' && features.auditLog && (() => {
            const allEntries = auditEntries || [];
            const filteredEntries = allEntries.filter(entry => {
              if (historyFilter === 'all') return true;
              if (historyFilter === 'settlement') return entry.entity_type === 'settlement' || entry.entity_type === 'settlement_attachment';
              if (historyFilter === 'expense') return entry.entity_type === 'expense' || entry.entity_type === 'attachment';
              return !['settlement', 'settlement_attachment', 'expense', 'attachment'].includes(entry.entity_type);
            });
            const filterDefs = [
              { id: 'all', label: t('gp.historyFilterAll') },
              { id: 'settlement', label: t('gp.historyFilterSettlements') },
              { id: 'expense', label: t('gp.historyFilterExpenses') },
              { id: 'other', label: t('gp.historyFilterOther') },
            ];
            return (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div className="sub-seg" role="tablist" style={{ alignSelf: 'flex-start' }}>
                  {filterDefs.map(f => (
                    <button
                      key={f.id}
                      type="button"
                      role="tab"
                      aria-selected={historyFilter === f.id}
                      className={historyFilter === f.id ? 'active' : ''}
                      onClick={() => setHistoryFilter(f.id)}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>
                <div className="shell-card" style={{ padding: 0 }} data-testid="audit-history-list">
                  {filteredEntries.length === 0 ? (
                    <div className="empty-state"><p>{t('gp.noActivity')}</p></div>
                  ) : (
                    filteredEntries.map(entry => {
                      const d = new Date(entry.created_at + 'Z');
                      const ts = Number.isNaN(d.getTime()) ? entry.created_at : d.toLocaleString(lang === 'zh' ? 'zh-CN' : 'en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
                      const info = describeAuditEntry(entry, members, baseCurrency, t);
                      const badgeStyle = AUDIT_BADGE_STYLES[info.badgeKind] || AUDIT_BADGE_STYLES.other;
                      return (
                        <div key={entry.id} style={{ padding: '10px 14px', borderBottom: '1px solid var(--border)', fontSize: '0.82rem', display: 'flex', flexDirection: 'column', gap: 4 }}>
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', minWidth: 0 }}>
                              <span style={{ fontSize: '0.68rem', fontWeight: 600, padding: '1px 7px', borderRadius: '999px', background: badgeStyle.bg, color: badgeStyle.color }}>
                                {info.badgeText}
                              </span>
                              <span>
                                <strong>{entry.member_name || t('gp.auditSystem')}</strong> {info.summary}
                              </span>
                            </div>
                            <span style={{ color: 'var(--text-muted)', fontSize: '0.72rem', flexShrink: 0 }}>{ts}</span>
                          </div>
                          {info.primaryDetail && (
                            <div style={{ fontWeight: 600, color: 'var(--text)', fontSize: '0.82rem', paddingLeft: 2, display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                              {(entry.entity_type === 'attachment' || entry.entity_type === 'settlement_attachment') && <PaperclipIcon size={12} />}
                              <span>{info.primaryDetail}</span>
                            </div>
                          )}
                          {info.subDetails.length > 0 && (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 2, paddingLeft: 2 }}>
                              {info.subDetails.map((line, i) => (
                                <div key={i} style={{ fontSize: '0.74rem', color: 'var(--text-dim)', lineHeight: 1.35 }}>
                                  {line}
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            );
          })()}
        </div>
      )}

          {tab === 'debts' && (() => {
            const allTx = transactions || [];
            const myDebts = actor?.id
              ? allTx
                  .filter(d => d.from.id === actor.id || d.to.id === actor.id)
                  .sort((a, b) => (a.from.id === actor.id ? 0 : 1) - (b.from.id === actor.id ? 0 : 1))
              : [];
            const otherDebts = actor?.id
              ? allTx.filter(d => d.from.id !== actor.id && d.to.id !== actor.id)
              : allTx;
            const sortedPending = actor?.id
              ? [...pendingSettlements].sort((a, b) => {
                  const aMine = (a.from_id || a.fromId) === actor.id || (a.to_id || a.toId) === actor.id ? 0 : 1;
                  const bMine = (b.from_id || b.fromId) === actor.id || (b.to_id || b.toId) === actor.id ? 0 : 1;
                  return aMine - bMine;
                })
              : pendingSettlements;
            const sortedDisputed = actor?.id
              ? [...disputedSettlements].sort((a, b) => {
                  const aMine = (a.from_id || a.fromId) === actor.id || (a.to_id || a.toId) === actor.id ? 0 : 1;
                  const bMine = (b.from_id || b.fromId) === actor.id || (b.to_id || b.toId) === actor.id ? 0 : 1;
                  return aMine - bMine;
                })
              : disputedSettlements;

            const renderDebtRow = (d, { highlightActor = false } = {}) => {
              const pairKey = `${d.from.id}|${d.to.id}`;
              const toMember = members?.find(m => m.id === d.to.id);
              const pendingForPair = pendingByPair[pairKey] || 0;
              const isYouPaying = actor?.id && d.from.id === actor.id;
              const isYouReceiving = actor?.id && d.to.id === actor.id;
              return (
                <div key={pairKey} className="debt-row">
                  <div className="debt-info">
                    <div className="debt-who">
                      {highlightActor && isYouPaying ? (
                        <><strong>{t('gp.you')}</strong> {t('gp.youOweName', { name: d.to.name })}</>
                      ) : highlightActor && isYouReceiving ? (
                        <>{t('gp.owesYou', { name: d.from.name })}</>
                      ) : (
                        <>{t('gp.owesName', { from: d.from.name, to: d.to.name })}</>
                      )}
                      {pendingForPair > 0 && (
                        <span style={{ marginLeft: 8, fontSize: '0.72rem', color: 'var(--text-muted)', fontWeight: 500 }}>
                          ({t('gp.pendingAmt', { amount: fmtMoney(pendingForPair) })})
                        </span>
                      )}
                    </div>
                    <div className={`debt-amount ${highlightActor && isYouReceiving ? 'balance-positive' : 'balance-negative'}`}>
                      {highlightActor && isYouReceiving ? '+' : '−'}{fmtMoney(d.amount)}
                      {isSettleConverting && (
                        <div style={{ fontSize: '0.72rem', fontWeight: 500, color: 'var(--text-dim)' }}>
                          ≈ {formatMoney(Math.round(d.amount * parsedSettleRate * 100) / 100, settleTargetCurrency)}
                        </div>
                      )}
                    </div>
                  </div>
                  <div className="debt-pay">
                    {toMember?.venmo_link && (() => {
                      const v = String(toMember.venmo_link).trim();
                      const url = /^https?:\/\//i.test(v) ? v : `https://${v}`;
                      if (!/^https?:\/\/(www\.)?venmo\.com\//i.test(url)) return null;
                      return (
                        <a
                          className="pay-link pay-venmo"
                          title="Open in Venmo"
                          href={url}
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          Venmo
                        </a>
                      );
                    })()}
                    {toMember?.zelle_handle && (
                      <button
                        className="pay-link pay-zelle"
                        title="Tap to copy Zelle info"
                        onClick={async () => {
                          const ok = await copyText(toMember.zelle_handle);
                          if (ok) {
                            setCopiedPay(pairKey);
                            setTimeout(() => setCopiedPay(null), 2000);
                          }
                        }}
                      >
                        {copiedPay === pairKey ? <span className="inline-icon" style={{ gap: 4 }}><CheckIcon size={12} /><span>{t('gp.copied')}</span></span> : `Zelle: ${toMember.zelle_handle}`}
                      </button>
                    )}
                    {adapter?.addSettlement && (
                      <button
                        type="button"
                        className="btn btn-secondary btn-xs"
                        style={{ width: 'auto', borderRadius: '999px' }}
                        onClick={() => handleQuickMarkPaid(d)}
                      >
                        {t('gp.markPaid')}
                      </button>
                    )}
                  </div>
                </div>
              );
            };

            const copySummaryBtn = (
              <button
                type="button"
                className="btn btn-secondary btn-xs"
                style={{ width: 'auto' }}
                onClick={copySettlementSummary}
              >
                {copiedSummary ? <><CheckIcon size={12} /><span>{t('gp.copiedSummary')}</span></> : t('gp.copySummary')}
              </button>
            );

            return (
            <div className="tab-panel" key="debts-panel">
              {/* Sub-View Tabs (List | Flow & Audit) */}
              <div className="sub-tabs-row" style={{ flexWrap: 'wrap', gap: 8 }}>
                <div className="sub-tabs" role="tablist" aria-label="Settle views">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={settleSub === 'list'}
                    className={settleSub === 'list' ? 'active' : ''}
                    onClick={() => setSettleSub('list')}
                  >
                    {t('gp.tabSettleList')}
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={settleSub === 'flow'}
                    className={settleSub === 'flow' ? 'active' : ''}
                    onClick={() => setSettleSub('flow')}
                  >
                    {t('gp.tabSettleFlow')}
                  </button>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginLeft: 'auto', flexWrap: 'wrap' }}>
                  {settleSub === 'list' && ((expenses || []).length > 0 || (settlements || []).length > 0) && copySummaryBtn}
                  {settleSub === 'list' && Boolean(adapter?.getExchangeRate) && allTx.length > 0 ? (
                    <button
                      type="button"
                      className={`btn btn-xs ${settleConvertEnabled ? 'btn-primary' : 'btn-secondary'}`}
                      style={{ width: 'auto', borderRadius: '999px', padding: '4px 10px', fontSize: '0.74rem', whiteSpace: 'nowrap' }}
                      aria-pressed={settleConvertEnabled}
                      title={t('settle.convertToggle')}
                      onClick={() => handleToggleSettleConvert(!settleConvertEnabled)}
                    >
                      {settleConvertEnabled
                        ? <span className="inline-icon" style={{ gap: 4 }}><span>{baseCurrency} → {settleTargetCurrency}</span><CloseIcon size={11} /></span>
                        : ((currencyMode === 'variable' || baseCurrency !== DEFAULT_CURRENCY)
                            ? <span className="inline-icon" style={{ gap: 4 }}><span>{baseCurrency}</span><ArrowLeftRightIcon size={12} /><span>{t('settle.convertShort')}</span></span>
                            : <span className="inline-icon" style={{ gap: 4 }}><ArrowLeftRightIcon size={12} /><span>{t('settle.convertShort')}</span></span>)}
                    </button>
                  ) : (
                    (currencyMode === 'variable' || baseCurrency !== DEFAULT_CURRENCY) && (
                      <span
                        style={{
                          fontSize: '0.74rem',
                          fontWeight: 600,
                          color: 'var(--text-dim)',
                          background: 'var(--surface2)',
                          border: '1px solid var(--border)',
                          borderRadius: '999px',
                          padding: '3px 10px',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {t('settle.currencyBadge', { currency: baseCurrency })}
                      </span>
                    )
                  )}
                </div>
              </div>

              {settleSub === 'flow' ? (
                <MoneyFlowAudit
                  members={members}
                  expenses={expenses}
                  settlements={settlements}
                  transactions={transactions}
                  actor={actor}
                  coveredByHead={coveredByHead}
                  baseCurrency={baseCurrency}
                />
              ) : (
            <>
              {(expenses || []).length === 0 && (settlements || []).length === 0 ? (
                <div className="all-settled is-empty" data-testid="settle-empty-state">
                  <span className="icon-badge is-round is-slate"><WalletIcon size={22} /></span>
                  <h3>{t('gp.settleEmptyTitle')}</h3>
                  <p>{t('gp.settleEmptySub')}</p>
                </div>
              ) : allSettled && pendingSettlements.length === 0 && disputedSettlements.length === 0 ? (
                Boolean(adapter?.setMemberExpensesDone) && !readiness.allSettled ? (
                  <div className="all-settled is-empty" data-testid="settle-collecting-even">
                    <span className="icon-badge is-round is-slate">
                      <ProgressRingIcon done={readiness.confirmedMembers.length} total={readiness.trackedMembers.length} size={22} />
                    </span>
                    <h3>{t('gp.evenWhileCollectingTitle')}</h3>
                    <p>{t('gp.evenWhileCollectingSub')}</p>
                    <button
                      type="button"
                      className="btn btn-secondary btn-xs"
                      style={{ width: 'auto', marginTop: 10 }}
                      onClick={() => setShowReadinessPanel(true)}
                    >
                      {t('gp.readinessViewChecklist')}
                    </button>
                  </div>
                ) : (
                  <div className="all-settled">
                    <span className="icon-badge is-round is-green"><FilledCheckCircleIcon size={24} /></span>
                    <h3>{t('gp.allSettledTitle')}</h3>
                    <p>{t('gp.allSettledSub')}</p>
                  </div>
                )
              ) : (
                <>
                  {Boolean(adapter?.setMemberExpensesDone) && ['collecting', 'collecting_updated', 'ready_updated'].includes(readiness.phase) && (() => {
                    const isUpdated = readiness.phase === 'collecting_updated' || readiness.phase === 'ready_updated';
                    const label = readiness.phase === 'ready_updated'
                      ? t('gp.readinessUpdated')
                      : readiness.phase === 'collecting_updated'
                        ? t('gp.readinessUpdatedCollecting', { done: readiness.confirmedMembers.length, total: readiness.trackedMembers.length })
                        : t('gp.readinessCollectingChip', { done: readiness.confirmedMembers.length, total: readiness.trackedMembers.length });
                    return (
                      <div className={`shell-settle-readiness-banner${isUpdated ? ' is-updated' : ''}`} data-testid="settle-readiness-banner" role="status">
                        <span className="shell-settle-readiness-banner-left">
                          {isUpdated ? <RefreshIcon size={14} /> : <ProgressRingIcon done={readiness.confirmedMembers.length} total={readiness.trackedMembers.length} size={14} />}
                          <span>{label}</span>
                        </span>
                        <button
                          type="button"
                          className="btn btn-secondary btn-xs"
                          style={{ width: 'auto', flexShrink: 0 }}
                          onClick={() => setShowReadinessPanel(true)}
                        >
                          {t('gp.readinessViewChecklist')}
                        </button>
                      </div>
                    );
                  })()}
                  {Boolean(adapter?.getExchangeRate) && allTx.length > 0 && settleConvertEnabled && (
                    <div className="card" style={{ padding: '8px 12px', display: 'flex', flexDirection: 'column', gap: 6 }}>
                      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                        <label className="form-label" style={{ margin: 0, fontSize: '0.76rem', whiteSpace: 'nowrap' }}>
                          {t('settle.convertTarget')}
                        </label>
                        <select
                          className="form-input"
                          style={{ width: 'auto', minWidth: 90, padding: '3px 8px', fontSize: '0.8rem' }}
                          value={settleTargetCurrency}
                          onChange={e => handleSettleTargetChange(e.target.value)}
                        >
                          {CURRENCIES.filter(c => c.code !== baseCurrency).map(c => (
                            <option key={c.code} value={c.code}>{c.code} ({c.symbol.trim()})</option>
                          ))}
                        </select>
                        <label className="form-label" style={{ margin: 0, fontSize: '0.76rem', whiteSpace: 'nowrap' }}>
                          {t('currency.exchangeRate')}
                        </label>
                        <input
                          type="number"
                          inputMode="decimal"
                          step="0.000001"
                          min="0.000001"
                          className="form-input"
                          style={{ width: 104, padding: '3px 8px', fontSize: '0.8rem' }}
                          placeholder="1.00"
                          value={settleExchangeRate}
                          onChange={e => { setSettleExchangeRate(e.target.value); setSettleRateError(''); }}
                        />
                        {adapter?.getExchangeRate && (
                          <button
                            type="button"
                            className="btn btn-secondary btn-xs"
                            style={{ width: 'auto', whiteSpace: 'nowrap' }}
                            disabled={fetchingSettleRate}
                            onClick={() => fetchSettleRate(settleTargetCurrency)}
                          >
                            {fetchingSettleRate ? t('currency.fetching') : <><RefreshIcon size={12} /><span>{t('currency.fetchRate')}</span></>}
                          </button>
                        )}
                      </div>
                      {settleRateError && (
                        <div style={{ fontSize: '0.74rem', color: 'var(--danger, #e5534b)' }}>{settleRateError}</div>
                      )}
                      {hasValidSettleRate && (
                        <div style={{ fontSize: '0.74rem', color: 'var(--text-dim)' }}>
                          {t('currency.rateHint', { from: baseCurrency, rate: parsedSettleRate, to: settleTargetCurrency })}
                        </div>
                      )}
                    </div>
                  )}
                  {sortedDisputed.length > 0 && (
                    <div className="card" data-testid="disputed-settlements-card" style={{ borderColor: 'rgba(217, 119, 6, 0.45)' }}>
                      <div className="card-title inline-icon" style={{ color: 'var(--amber-text)', gap: 6 }}>
                        <AlertTriangleIcon size={14} />
                        <span>{t('gp.disputedSection')} ({sortedDisputed.length})</span>
                      </div>
                      <div style={{ fontSize: '0.78rem', color: 'var(--text-dim)', marginBottom: 10, lineHeight: 1.4 }}>
                        {t('gp.disputedWarningNote')}
                      </div>
                      {sortedDisputed.map(s => {
                        const fromName = s.from_name || members?.find(m => m.id === (s.from_id || s.fromId))?.name || '?';
                        const toName = s.to_name || members?.find(m => m.id === (s.to_id || s.toId))?.name || '?';
                        const atts = s.attachments || [];
                        return (
                          <div key={s.id} className="settlement-item" style={{ flexWrap: 'wrap', gap: 8 }}>
                            <div style={{ flex: 1, minWidth: 160 }}>
                              <div style={{ fontWeight: 600, fontSize: '0.9rem', display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                                <span>{t('gp.paidSentence', { from: fromName, to: toName })}</span>
                                <span className="settlement-status disputed" style={{ fontSize: '0.68rem', padding: '1px 7px', borderRadius: '999px', fontWeight: 600 }}>
                                  {t('gp.disputedBadge')}
                                </span>
                              </div>
                              <div style={{ fontSize: '0.82rem', color: 'var(--text-dim)' }}>
                                {fmtMoney(s.amount)}
                                {s.settled_currency && s.settled_amount != null && (
                                  <span style={{ marginLeft: 6, fontSize: '0.75rem' }}>
                                    · {t('settle.settledAs', { amount: formatMoney(s.settled_amount, s.settled_currency), rate: s.exchange_rate })}
                                  </span>
                                )}
                              </div>
                              {atts.length > 0 && (
                                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 4 }}>
                                  {atts.map(a => (
                                    <span key={a.id} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: '0.72rem', background: 'var(--surface2)', border: '1px solid var(--border)', borderRadius: '999px', padding: '2px 4px 2px 8px' }}>
                                      <a
                                        href={adapter.getSettlementAttachmentUrl ? adapter.getSettlementAttachmentUrl(a.id) : '#'}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        style={{ color: 'var(--accent)', textDecoration: 'none', maxWidth: 140, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', display: 'inline-flex', alignItems: 'center', gap: 4 }}
                                      >
                                        <PaperclipIcon size={11} />
                                        <span>{a.filename}</span>
                                      </a>
                                      {adapter.deleteSettlementAttachment && (
                                        <button
                                          type="button"
                                          className="btn btn-xs btn-danger-pill"
                                          style={{ padding: '1px 7px', fontSize: '0.68rem' }}
                                          onClick={() => handleDeleteSettlementProof(a.id, a.filename)}
                                          title={t('gp.deleteProof')}
                                        >
                                          {t('common.delete')}
                                        </button>
                                      )}
                                    </span>
                                  ))}
                                </div>
                              )}
                            </div>
                            <div style={{ display: 'flex', gap: 6, flexShrink: 0, alignItems: 'center', flexWrap: 'wrap' }}>
                              {adapter.uploadSettlementAttachment && (
                                <label className="btn btn-secondary btn-xs" style={{ width: 'auto', cursor: 'pointer', margin: 0 }}>
                                  <PaperclipIcon size={12} />
                                  <span>{uploadingProofId === s.id ? t('gp.uploadingProof') : t('gp.uploadProof')}</span>
                                  <input
                                    type="file"
                                    accept="image/*,.pdf"
                                    style={{ display: 'none' }}
                                    disabled={uploadingProofId === s.id}
                                    onChange={e => {
                                      const f = e.target.files?.[0];
                                      e.target.value = '';
                                      if (f) handleUploadSettlementProof(s.id, f);
                                    }}
                                  />
                                </label>
                              )}
                              {adapter.confirmSettlement && (
                                <button className="btn btn-primary btn-xs" style={{ width: 'auto' }} onClick={() => confirmSettlement(s.id)} title={t('gp.confirmBtn')}>
                                  <CheckIcon size={12} />
                                  <span>{t('gp.confirmBtn')}</span>
                                </button>
                              )}
                              {adapter.cancelSettlement && (
                                <button className="btn btn-xs btn-danger-pill" onClick={() => cancelSettlement(s.id)} title={t('gp.cancelSettlementTitle')}>
                                  {t('common.cancel')}
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                  {sortedPending.length > 0 && (
                    <div className="card" data-testid="pending-settlements-card">
                      <div className="card-title inline-icon" style={{ gap: 6 }}>
                        <ClockIcon size={14} />
                        <span>{t('gp.pendingSection')} ({sortedPending.length})</span>
                      </div>
                      <div style={{ fontSize: '0.78rem', color: 'var(--text-dim)', marginBottom: 10, lineHeight: 1.4 }}>
                        {t('gp.pendingWarningNote')}
                      </div>
                      {sortedPending.map(s => {
                        const fromName = s.from_name || members?.find(m => m.id === (s.from_id || s.fromId))?.name || '?';
                        const toName = s.to_name || members?.find(m => m.id === (s.to_id || s.toId))?.name || '?';
                        const atts = s.attachments || [];
                        return (
                          <div key={s.id} className="settlement-item" style={{ flexWrap: 'wrap', gap: 8 }}>
                            <div style={{ flex: 1, minWidth: 160 }}>
                              <div style={{ fontWeight: 600, fontSize: '0.9rem', display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                                <span>{t('gp.paidSentence', { from: fromName, to: toName })}</span>
                                <span style={{ fontSize: '0.68rem', padding: '1px 7px', borderRadius: '999px', background: 'var(--surface2)', color: 'var(--text-dim)', border: '1px solid var(--border)', fontWeight: 500 }}>
                                  {t('gp.unconfirmedBadge')}
                                </span>
                              </div>
                              <div style={{ fontSize: '0.82rem', color: 'var(--text-dim)' }}>
                                {fmtMoney(s.amount)}
                                {s.settled_currency && s.settled_amount != null && (
                                  <span style={{ marginLeft: 6, fontSize: '0.75rem' }}>
                                    · {t('settle.settledAs', { amount: formatMoney(s.settled_amount, s.settled_currency), rate: s.exchange_rate })}
                                  </span>
                                )}
                              </div>
                              {atts.length > 0 && (
                                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 4 }}>
                                  {atts.map(a => (
                                    <span key={a.id} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: '0.72rem', background: 'var(--surface2)', border: '1px solid var(--border)', borderRadius: '999px', padding: '2px 4px 2px 8px' }}>
                                      <a
                                        href={adapter.getSettlementAttachmentUrl ? adapter.getSettlementAttachmentUrl(a.id) : '#'}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        style={{ color: 'var(--accent)', textDecoration: 'none', maxWidth: 140, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', display: 'inline-flex', alignItems: 'center', gap: 4 }}
                                      >
                                        <PaperclipIcon size={11} />
                                        <span>{a.filename}</span>
                                      </a>
                                      {adapter.deleteSettlementAttachment && (
                                        <button
                                          type="button"
                                          className="btn btn-xs btn-danger-pill"
                                          style={{ padding: '1px 7px', fontSize: '0.68rem' }}
                                          onClick={() => handleDeleteSettlementProof(a.id, a.filename)}
                                          title={t('gp.deleteProof')}
                                        >
                                          {t('common.delete')}
                                        </button>
                                      )}
                                    </span>
                                  ))}
                                </div>
                              )}
                            </div>
                            <div style={{ display: 'flex', gap: 6, flexShrink: 0, alignItems: 'center', flexWrap: 'wrap' }}>
                              {adapter.uploadSettlementAttachment && (
                                <label className="btn btn-secondary btn-xs" style={{ width: 'auto', cursor: 'pointer', margin: 0 }}>
                                  <PaperclipIcon size={12} />
                                  <span>{uploadingProofId === s.id ? t('gp.uploadingProof') : t('gp.uploadProof')}</span>
                                  <input
                                    type="file"
                                    accept="image/*,.pdf"
                                    style={{ display: 'none' }}
                                    disabled={uploadingProofId === s.id}
                                    onChange={e => {
                                      const f = e.target.files?.[0];
                                      e.target.value = '';
                                      if (f) handleUploadSettlementProof(s.id, f);
                                    }}
                                  />
                                </label>
                              )}
                              {adapter.confirmSettlement && (
                                <>
                                  <button type="button" className="btn btn-primary btn-xs" style={{ width: 'auto' }} onClick={() => confirmSettlement(s.id)} title={t('gp.confirmBtn')}>
                                    <CheckIcon size={12} />
                                    <span>{t('gp.confirmBtn')}</span>
                                  </button>
                                  <button type="button" className="btn btn-secondary btn-xs" style={{ width: 'auto' }} onClick={() => disputeSettlement(s.id)} title={t('gp.disputeBtn')}>
                                    <span>{t('gp.disputeBtn')}</span>
                                  </button>
                                </>
                              )}
                              {adapter.cancelSettlement && (
                                <button type="button" className="btn btn-xs btn-danger-pill" onClick={() => cancelSettlement(s.id)} title={t('gp.cancelSettlementTitle')}>
                                  {t('common.cancel')}
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                  {allTx.length > 0 && actor?.id && (
                    <div className="card" data-testid="your-settlements-card">
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                        <div className="card-title" style={{ marginBottom: 0 }}>{t('gp.yourSettlements')}</div>
                      </div>
                      {myDebts.length > 0 ? (
                        myDebts.map(d => renderDebtRow(d, { highlightActor: true }))
                      ) : (
                        <div className="inline-icon" style={{ fontSize: '0.86rem', color: 'var(--green)', fontWeight: 500, padding: '6px 0' }}>
                          <CheckCircleIcon size={14} />
                          <span>{t('gp.allSettledUpYou')}</span>
                        </div>
                      )}
                    </div>
                  )}
                  {otherDebts.length > 0 && (
                    <div className="card" data-testid="everyone-else-card">
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                        <div className="card-title" style={{ marginBottom: 0 }}>
                          {actor?.id ? t('gp.everyoneElse') : t('gp.whoOwesWhom')}
                        </div>
                      </div>
                      {otherDebts.map(d => renderDebtRow(d))}
                    </div>
                  )}
                </>
              )}
              {(() => {
                const confirmedList = settlements?.filter(s => s.status === 'confirmed') || [];
                if (confirmedList.length === 0) return null;
                return (
                  <div className="card">
                    <div className="card-title" style={{ cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 6 }} onClick={() => setShowConfirmed(v => !v)}>
                      <span className="inline-icon" style={{ gap: 6 }}>
                        <span>{t('gp.confirmedCount', { count: confirmedList.length })}</span>
                        <ChevronDownIcon size={11} className={showConfirmed ? '' : 'chev-rot-right'} />
                      </span>
                    </div>
                    {showConfirmed && confirmedList.map(s => {
                      const fromName = s.from_name || members?.find(m => m.id === (s.from_id || s.fromId))?.name || '?';
                      const toName = s.to_name || members?.find(m => m.id === (s.to_id || s.toId))?.name || '?';
                      const atts = s.attachments || [];
                      return (
                        <div key={s.id} className="settlement-item" style={{ flexWrap: 'wrap', gap: 8 }}>
                          <div style={{ flex: 1, minWidth: 160 }}>
                            <div style={{ fontWeight: 600, fontSize: '0.9rem' }}>{fromName} → {toName}</div>
                            <div style={{ fontSize: '0.82rem', color: 'var(--text-dim)' }}>
                              {fmtMoney(s.amount)}
                              {s.settled_currency && s.settled_amount != null && (
                                <span style={{ marginLeft: 6, fontSize: '0.75rem' }}>
                                  · {t('settle.settledAs', { amount: formatMoney(s.settled_amount, s.settled_currency), rate: s.exchange_rate })}
                                </span>
                              )}
                            </div>
                            {atts.length > 0 && (
                              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 4 }}>
                                {atts.map(a => (
                                  <a
                                    key={a.id}
                                    href={adapter.getSettlementAttachmentUrl ? adapter.getSettlementAttachmentUrl(a.id) : '#'}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    style={{ fontSize: '0.72rem', background: 'var(--surface2)', border: '1px solid var(--border)', borderRadius: '999px', padding: '2px 8px', color: 'var(--accent)', textDecoration: 'none', maxWidth: 150, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', display: 'inline-flex', alignItems: 'center', gap: 4 }}
                                  >
                                    <PaperclipIcon size={11} />
                                    <span>{a.filename}</span>
                                  </a>
                                ))}
                              </div>
                            )}
                          </div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0, flexWrap: 'wrap' }}>
                            {adapter.uploadSettlementAttachment && (
                              <label className="btn btn-secondary btn-xs" style={{ width: 'auto', cursor: 'pointer', margin: 0 }}>
                                <PaperclipIcon size={12} />
                                <span>{uploadingProofId === s.id ? t('gp.uploadingProof') : t('gp.uploadProof')}</span>
                                <input
                                  type="file"
                                  accept="image/*,.pdf"
                                  style={{ display: 'none' }}
                                  disabled={uploadingProofId === s.id}
                                  onChange={e => {
                                    const f = e.target.files?.[0];
                                    e.target.value = '';
                                    if (f) handleUploadSettlementProof(s.id, f);
                                  }}
                                />
                              </label>
                            )}
                            <span className="settlement-status confirmed" style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}><CheckIcon size={12} /></span>
                            {adapter.unconfirmSettlement && (
                              <button
                                type="button"
                                className="btn btn-secondary btn-xs"
                                style={{ width: 'auto' }}
                                onClick={() => unconfirmSettlement(s.id)}
                                title={t('gp.unconfirmTitle')}
                              >
                                {t('gp.unconfirmBtn')}
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                );
              })()}
              {features.auditLog && (() => {
                const settlementLogs = (auditEntries || []).filter(
                  e => e.entity_type === 'settlement' || e.entity_type === 'settlement_attachment'
                );
                return (
                  <div className="card" data-testid="settlement-history-card">
                    <div
                      className="card-title"
                      style={{ cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 6, marginBottom: showSettlementHistory ? 8 : 0 }}
                      onClick={() => setShowSettlementHistory(v => !v)}
                    >
                      <span className="inline-icon" style={{ gap: 6 }}>
                        <HistoryIcon size={14} />
                        <span>{t('gp.settlementHistoryTitle', { count: settlementLogs.length })}</span>
                        <ChevronDownIcon size={11} className={showSettlementHistory ? '' : 'chev-rot-right'} />
                      </span>
                    </div>
                    {showSettlementHistory && (
                      settlementLogs.length === 0 ? (
                        <div style={{ fontSize: '0.8rem', color: 'var(--text-dim)', padding: '4px 0' }}>
                          {t('gp.settlementHistoryEmpty')}
                        </div>
                      ) : (
                        <div style={{ display: 'flex', flexDirection: 'column' }}>
                          {settlementLogs.map(entry => {
                            const d = new Date(entry.created_at + 'Z');
                            const ts = Number.isNaN(d.getTime()) ? entry.created_at : d.toLocaleString(lang === 'zh' ? 'zh-CN' : 'en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
                            const info = describeAuditEntry(entry, members, baseCurrency, t);
                            const badgeStyle = AUDIT_BADGE_STYLES[info.badgeKind] || AUDIT_BADGE_STYLES.other;
                            return (
                              <div key={entry.id} className="settlement-item" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 4, padding: '8px 0' }}>
                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', fontSize: '0.82rem' }}>
                                    <span style={{ fontSize: '0.68rem', fontWeight: 600, padding: '1px 7px', borderRadius: '999px', background: badgeStyle.bg, color: badgeStyle.color }}>
                                      {info.badgeText}
                                    </span>
                                    <span><strong>{entry.member_name || t('gp.auditSystem')}</strong> {info.summary}</span>
                                  </div>
                                  <span style={{ color: 'var(--text-muted)', fontSize: '0.72rem', flexShrink: 0 }}>{ts}</span>
                                </div>
                                {info.primaryDetail && (
                                  <div style={{ fontWeight: 600, fontSize: '0.84rem', color: 'var(--text)', display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                                    {(entry.entity_type === 'attachment' || entry.entity_type === 'settlement_attachment') && <PaperclipIcon size={12} />}
                                    <span>{info.primaryDetail}</span>
                                  </div>
                                )}
                                {info.subDetails.length > 0 && (
                                  <div style={{ fontSize: '0.74rem', color: 'var(--text-dim)' }}>
                                    {info.subDetails.join(' · ')}
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      )
                    )}
                  </div>
                );
              })()}
            </>
              )}
          </div>
          );
          })()}

          {tab === 'people' && (
            <div className="tab-panel" key="people-panel" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              {/* High-trust inline Add Person bar (hidden for non-admins when roster is locked) */}
              {adapter?.addMember && (!rosterLocked || isAdmin) && (
                <form
                  className="shell-card"
                  style={{ padding: '10px 12px', display: 'flex', alignItems: 'center', gap: 8 }}
                  onSubmit={async (ev) => {
                    ev.preventDefault();
                    await addMember();
                  }}
                >
                  <input
                    className="shell-qa-input"
                    placeholder={t('gp.addPersonPlaceholder')}
                    value={newMember}
                    onChange={e => setNewMember(e.target.value)}
                    maxLength={30}
                  />
                  <button
                    type="submit"
                    className="btn btn-primary btn-xs"
                    style={{ width: 'auto', padding: '7px 14px', borderRadius: 10 }}
                    disabled={!newMember.trim()}
                  >
                    + {t('gp.addPersonBtn')}
                  </button>
                  {(adapter?.extractMembersFromImage || adapter?.addMembersBatch) && (
                    <button
                      type="button"
                      className="btn btn-secondary btn-xs"
                      style={{ width: 'auto', padding: '7px 12px', borderRadius: 10, whiteSpace: 'nowrap' }}
                      onClick={() => setShowImportMembers(true)}
                    >
                      {t('gp.importMembersBtn')}
                    </button>
                  )}
                </form>
              )}

              {/* Households & Shortcuts */}
              {adapter?.addSubgroup && (
                <div className="shell-card" style={{ padding: 14 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10, gap: 8 }}>
                    <div>
                      <div style={{ fontSize: '0.88rem', fontWeight: 700, color: 'var(--text)' }}>{t('gp.householdsTitle')}</div>
                      <div style={{ fontSize: '0.74rem', color: 'var(--text-muted)' }}>{t('gp.householdsSub')}</div>
                    </div>
                    <button
                      type="button"
                      className="btn btn-xs"
                      style={{ width: 'auto', borderRadius: '999px', background: 'var(--accent-soft)', color: 'var(--accent-text)', fontWeight: 600, padding: '5px 12px' }}
                      onClick={() => {
                        setEditingSubgroup(null);
                        setSgLabel('');
                        setSgMembers([]);
                        setSgHeads([]);
                        setSgNewMemberName('');
                        setSgAddedMembers([]);
                        setSgError('');
                        setShowSubgroupModal(true);
                      }}
                    >
                      {t('gp.subgroupBtn')}
                    </button>
                  </div>
                  {subgroups.length === 0 ? (
                    <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>
                      {t('gp.subgroupsEmpty')}
                    </div>
                  ) : (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                      {subgroups.map(sg => {
                        const sgMemberObjs = (sg.member_ids || []).map(id => members?.find(m => m.id === id)).filter(Boolean);
                        const sgHeadObjs = (sg.head_ids || []).map(id => members?.find(m => m.id === id)).filter(Boolean);
                        const headNames = sgHeadObjs.map(m => m.name).join(', ');
                        return (
                          <div key={sg.id} style={{
                            padding: '10px 12px', background: 'var(--surface2)', borderRadius: 12,
                            border: '1px solid var(--border)', display: 'flex', flexDirection: 'column', gap: 5,
                          }}>
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                                <span style={{ fontWeight: 600, fontSize: '0.86rem' }}>{sg.label}</span>
                                {sgHeadObjs.length > 0 ? (
                                  <span style={{
                                    fontSize: '0.7rem', fontWeight: 600, padding: '1px 8px', borderRadius: '999px',
                                    background: 'var(--accent-soft)', color: 'var(--accent-text)',
                                  }}>
                                    {t('gp.billedTo', { names: headNames })}
                                  </span>
                                ) : (
                                  <span style={{
                                    fontSize: '0.7rem', fontWeight: 500, padding: '1px 8px', borderRadius: '999px',
                                    background: 'var(--surface)', color: 'var(--text-muted)', border: '1px solid var(--border)',
                                  }}>
                                    {t('gp.shortcutTag')}
                                  </span>
                                )}
                              </div>
                              <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
                                <button
                                  type="button"
                                  className="btn btn-secondary btn-xs"
                                  style={{ width: 'auto' }}
                                  onClick={() => {
                                    setEditingSubgroup(sg);
                                    setSgLabel(sg.label || '');
                                    setSgMembers(sg.member_ids || []);
                                    setSgHeads(sg.head_ids || []);
                                    setSgNewMemberName('');
                                    setSgAddedMembers([]);
                                    setSgError('');
                                  setShowSubgroupModal(true);
                                  }}
                                >
                                  {t('common.edit')}
                                </button>
                                <button
                                  type="button"
                                  className="btn btn-xs btn-danger-pill"
                                  onClick={async () => {
                                    askConfirm(t('gp.deleteSubgroupTitle'), t('gp.deleteSubgroupMsg', { label: sg.label }), async () => {
                                      try {
                                        await adapter.deleteSubgroup(sg.id);
                                        if (refreshLedger) refreshLedger();
                                      } catch (err) { setError(err.message); }
                                    }, t('common.delete'), { destructive: true, showTrash: true });
                                  }}
                                >
                                  {t('common.delete')}
                                </button>
                              </div>
                            </div>
                            <div style={{ fontSize: '0.76rem', color: 'var(--text-dim)' }}>
                              {sgMemberObjs.map(m => m.name).join(', ')}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {/* All People — Self-Service Flexible Editor */}
              <div className="shell-card">
                <div style={{
                  padding: '12px 14px', borderBottom: '1px solid var(--border)',
                  display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '0.78rem',
                }}>
                  <span style={{ fontWeight: 700, color: 'var(--text)' }}>{t('gp.peopleSection', { count: members?.length || 0 })}</span>
                  {adapter?.editMember && (
                    <span style={{ color: 'var(--text-muted)', fontSize: '0.72rem' }}>
                      {rosterLocked && !isAdmin ? t('gp.peopleEditHintLocked') : t('gp.peopleEditHint')}
                    </span>
                  )}
                </div>
                {(members || []).map((m, idx) => {
                  const bal = balances?.[m.id]?.balance || 0;
                  const isActor = m.id === actor?.id;
                  const headLabel = coveredByHead[m.id];
                  const isEditingThis = editingMemberId === m.id;
                  return (
                    <div key={m.id} style={{ padding: '12px 14px', borderTop: idx > 0 ? '1px solid var(--border)' : 'none' }}>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                          <span className="pcard-avatar" style={{ background: m.color || '#666', width: 32, height: 32, fontSize: '0.74rem' }}>{initialsOf(m.name)}</span>
                          <div style={{ minWidth: 0 }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                              <span style={{ fontWeight: 600, fontSize: '0.88rem' }}>{m.name}{isActor ? ` ${t('gp.youTag')}` : ''}</span>
                              {headLabel && (
                                <span style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>{t('gp.billedTo', { names: headLabel })}</span>
                              )}
                            </div>
                            <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>
                              {[m.venmo_link ? `Venmo: ${m.venmo_link}` : null, m.zelle_handle ? `Zelle: ${m.zelle_handle}` : null].filter(Boolean).join(' · ') || t('gp.noPaymentHandle')}
                            </div>
                          </div>
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
                          <span className={`pcard-bal ${bal > 0.005 ? 'balance-positive' : bal < -0.005 ? 'balance-negative' : 'balance-zero'}`} style={{ fontWeight: 700, fontSize: '0.86rem' }}>
                            {fmtSigned(bal)}
                          </span>
                          {adapter?.editMember && (
                            <button
                              type="button"
                              className="btn btn-secondary btn-xs"
                              style={{ width: 'auto' }}
                              onClick={() => {
                                if (isEditingThis) {
                                  setEditingMemberId(null);
                                } else {
                                  setEditingMemberId(m.id);
                                  setMemberEditDraft({
                                    name: m.name || '',
                                    venmo_link: m.venmo_link || '',
                                    zelle_handle: m.zelle_handle || '',
                                  });
                                }
                              }}
                            >
                              {isEditingThis ? t('common.close') : t('common.edit')}
                            </button>
                          )}
                        </div>
                      </div>

                      {isEditingThis && (
                        <form
                          style={{ marginTop: 10, padding: 12, borderRadius: 12, background: 'var(--surface2)', border: '1px solid var(--border)', display: 'flex', flexDirection: 'column', gap: 8 }}
                          onSubmit={async (ev) => {
                            ev.preventDefault();
                            if (!memberEditDraft.name.trim()) return;
                            setSavingMemberEdit(true);
                            setError('');
                            try {
                              await adapter.editMember(m.id, {
                                name: memberEditDraft.name.trim(),
                                venmo_link: memberEditDraft.venmo_link.trim() || null,
                                zelle_handle: memberEditDraft.zelle_handle.trim() || null,
                              });
                              setEditingMemberId(null);
                              if (onRefresh) onRefresh();
                            } catch (err) {
                              setError(err.message);
                            } finally {
                              setSavingMemberEdit(false);
                            }
                          }}
                        >
                          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 8 }}>
                            <label style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                              <span className="form-label" style={{ margin: 0, fontSize: '0.7rem' }}>{t('gp.nameLabel')}</span>
                              <input
                                className="form-input"
                                style={{ padding: '7px 10px', fontSize: '0.82rem' }}
                                placeholder={t('gp.memberNamePh')}
                                value={memberEditDraft.name}
                                onChange={e => setMemberEditDraft(d => ({ ...d, name: e.target.value }))}
                                maxLength={30}
                              />
                            </label>
                            <label style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                              <span className="form-label" style={{ margin: 0, fontSize: '0.7rem' }}>{t('gp.venmoLabel')}</span>
                              <input
                                className="form-input"
                                style={{ padding: '7px 10px', fontSize: '0.82rem' }}
                                placeholder={t('gp.venmoPh')}
                                value={memberEditDraft.venmo_link}
                                onChange={e => setMemberEditDraft(d => ({ ...d, venmo_link: e.target.value }))}
                              />
                            </label>
                            <label style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                              <span className="form-label" style={{ margin: 0, fontSize: '0.7rem' }}>{t('gp.zelleLabel')}</span>
                              <input
                                className="form-input"
                                style={{ padding: '7px 10px', fontSize: '0.82rem' }}
                                placeholder={t('gp.zellePh')}
                                value={memberEditDraft.zelle_handle}
                                onChange={e => setMemberEditDraft(d => ({ ...d, zelle_handle: e.target.value }))}
                                maxLength={100}
                              />
                            </label>
                          </div>
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginTop: 2 }}>
                            {adapter?.removeMember && (!rosterLocked || isAdmin) ? (
                              <button
                                type="button"
                                className="btn btn-xs btn-danger-pill"
                                onClick={() => removeMember(m.id, m.name)}
                              >
                                {t('gp.removeName', { name: m.name })}
                              </button>
                            ) : <span />}
                            <button type="submit" className="btn btn-primary btn-xs" style={{ width: 'auto' }} disabled={savingMemberEdit || !memberEditDraft.name.trim()}>
                              {savingMemberEdit ? t('common.saving') : t('gp.saveChanges')}
                            </button>
                          </div>
                        </form>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* First-Class Embedded Trip Hub (Notes · Stay · Lists · Arrivals) */}
          {hasTripTab && (
            <GroupInfoSheet
              inline
              open={tab === 'trip'}
              onClose={() => setTab('expenses')}
              info={info ?? null}
              loading={Boolean(infoLoading)}
              error={infoError || ''}
              notes={notes || []}
              members={members || []}
              actor={actor}
              adapter={adapter}
              onRefresh={onRefresh}
              onRefreshInfo={onRefreshInfo}
              onLogExpense={(itemText) => {
                setQaDesc(itemText);
                setQaExpanded(true);
                setQaShowPicker(true);
                setTab('expenses');
                setActivitySub('list');
                requestAnimationFrame(() => qaAmtRef.current?.focus());
              }}
            />
          )}

      {showReadinessPanel && Boolean(adapter?.setMemberExpensesDone) && readiness.phase !== 'empty' && (() => {
        const doneCount = readiness.confirmedMembers.length;
        const totalTracked = readiness.trackedMembers.length;
        const lastExpRel = readiness.expensesUpdatedMs !== null
          ? formatRelativeTime(readiness.expensesUpdatedMs, t)
          : '';
        const actorDepEntry = actorMember
          ? readiness.coveredDependents.find(d => d.member.id === actorMember.id)
          : null;
        const actorToggleBusy = Boolean(togglingDoneId);
        const showPinnedYou = Boolean(actorMember && readiness.phase !== 'settled');
        const markUpToDateTargetId = actorDepEntry
          ? (actorDepEntry.headIds.find(hid => Boolean(members?.find(m => m.id === hid)?.expenses_done_at)) || actorDepEntry.headIds[0])
          : actorMember?.id;

        let titleIcon = <ProgressRingIcon done={doneCount} total={totalTracked} size={16} />;
        let titleTone = 'is-collecting';
        if (readiness.phase === 'settled') {
          titleIcon = <FilledCheckCircleIcon size={16} />;
          titleTone = 'is-settled';
        } else if (readiness.phase === 'ready') {
          titleIcon = <CheckCircleIcon size={16} />;
          titleTone = 'is-ready';
        } else if (readiness.phase === 'ready_updated' || readiness.phase === 'collecting_updated') {
          titleIcon = <RefreshIcon size={16} />;
          titleTone = 'is-updated';
        }

        const otherTracked = [...readiness.unconfirmedMembers, ...readiness.confirmedMembers]
          .filter(m => !showPinnedYou || m.id !== actorMember.id);
        const otherDependents = readiness.coveredDependents
          .filter(d => !showPinnedYou || d.member.id !== actorMember.id);

        return (
          <div className="modal-backdrop" onClick={() => setShowReadinessPanel(false)}>
            <div
              className="modal shell-readiness-modal"
              role="dialog"
              aria-modal="true"
              aria-label={t('gp.readinessModalTitle')}
              data-testid="readiness-modal"
              onClick={e => e.stopPropagation()}
            >
              <div className="shell-readiness-modal-head">
                <div>
                  <h2 className="shell-readiness-modal-title">
                    <span className={`shell-readiness-title-icon ${titleTone}`}>{titleIcon}</span>
                    <span>{t('gp.readinessModalTitle')}</span>
                  </h2>
                  <div className="shell-readiness-modal-meta">
                    {t('gp.readinessConfirmedCount', { done: doneCount, total: totalTracked })}
                    {lastExpRel ? ` · ${t('gp.readinessLastExpense', { time: lastExpRel })}` : ''}
                  </div>
                </div>
                <button
                  type="button"
                  className="shell-readiness-modal-close"
                  aria-label={t('common.close')}
                  onClick={() => setShowReadinessPanel(false)}
                >
                  <CloseIcon size={14} />
                </button>
              </div>

              <div className="shell-readiness-modal-hint">
                {t('gp.readinessPanelHint')}
              </div>

              {showPinnedYou && (() => {
                const actorDoneRel = isActorDirectlyDone
                  ? formatRelativeTime(parseDbTimestampMs(actorMember.expenses_done_at), t)
                  : '';
                const actorSub = isActorDirectlyDone
                  ? (actorDoneRel ? t('gp.readinessConfirmedAt', { time: actorDoneRel }) : t('gp.readinessStatusDone'))
                  : actorDepEntry
                    ? t('gp.readinessFollowsHead', { name: actorDepEntry.headNames })
                    : t('gp.readinessNotConfirmedYet');
                return (
                  <div className="shell-readiness-you-card" data-testid={`readiness-row-${actorMember.id}`}>
                    <div className="shell-readiness-row-left">
                      <span className="member-dot" style={{ background: actorMember.color || '#666' }} />
                      <div className="shell-readiness-row-info">
                        <span className="shell-readiness-row-name">
                          {actorMember.name} {t('gp.youTag')}
                        </span>
                        <span className="shell-readiness-row-sub">{actorSub}</span>
                      </div>
                    </div>
                    <button
                      type="button"
                      className={`shell-readiness-row-btn ${isActorDirectlyDone || actorDepEntry?.headDone ? 'is-done' : ''}`}
                      data-testid="modal-actor-done-toggle"
                      disabled={actorToggleBusy}
                      aria-pressed={isActorDirectlyDone}
                      onClick={() => handleToggleMemberDone(actorMember.id, !isActorDirectlyDone)}
                    >
                      {isActorDirectlyDone ? (
                        <><CheckCircleIcon size={13} /><span>{t('gp.readinessImDone')}</span></>
                      ) : actorDepEntry?.headDone ? (
                        <><CheckCircleIcon size={13} /><span>{t('gp.readinessCoveredBy', { name: actorDepEntry.confirmedHeadNames || actorDepEntry.headNames })}</span></>
                      ) : (
                        <><CheckCircleIcon size={13} /><span>{t('gp.readinessDoneAdding')}</span></>
                      )}
                    </button>
                  </div>
                );
              })()}

              {readiness.hasNewExpenseAlert && (
                <div className="shell-readiness-alert" role="status">
                  <div className="shell-readiness-alert-left" style={{ flexDirection: 'column', alignItems: 'flex-start', gap: 2 }}>
                    <span className="inline-icon" style={{ gap: 6 }}>
                      <RefreshIcon size={14} />
                      <span>{t('gp.readinessUpdatedAlert')}</span>
                    </span>
                    {!readiness.allConfirmed && (
                      <span style={{ fontSize: '0.72rem', fontWeight: 400, opacity: 0.9 }}>
                        {t('gp.readinessCollectingUpdatedHint')}
                      </span>
                    )}
                  </div>
                  {readiness.allConfirmed && markUpToDateTargetId && (
                    <button
                      type="button"
                      className="shell-readiness-mini-btn"
                      data-testid="readiness-mark-up-to-date"
                      disabled={actorToggleBusy}
                      onClick={() => handleToggleMemberDone(markUpToDateTargetId, true)}
                    >
                      {t('gp.readinessMarkUpToDate')}
                    </button>
                  )}
                </div>
              )}

              <div className="shell-readiness-list">
                {otherTracked.map(m => {
                  const isDone = Boolean(m.expenses_done_at);
                  const doneRel = isDone ? formatRelativeTime(parseDbTimestampMs(m.expenses_done_at), t) : '';
                  const didPay = readiness.payerMemberIds.has(m.id);
                  const metaParts = [];
                  if (didPay) metaParts.push(t('gp.readinessPaidTag'));
                  if (doneRel) metaParts.push(t('gp.readinessConfirmedAt', { time: doneRel }));
                  return (
                    <div key={m.id} className="shell-readiness-row" data-testid={`readiness-row-${m.id}`}>
                      <div className="shell-readiness-row-left">
                        <span className="member-dot" style={{ background: m.color || '#666' }} />
                        <div className="shell-readiness-row-info">
                          <span className="shell-readiness-row-name">{m.name}</span>
                          {metaParts.length > 0 && (
                            <span className="shell-readiness-row-sub">{metaParts.join(' · ')}</span>
                          )}
                        </div>
                      </div>
                      <button
                        type="button"
                        className={`shell-readiness-row-btn ${isDone ? 'is-done' : ''}`}
                        data-testid={`readiness-toggle-${m.id}`}
                        aria-pressed={isDone}
                        aria-label={`${m.name}: ${isDone ? t('gp.readinessStatusDone') : t('gp.readinessStatusPending')}`}
                        disabled={Boolean(togglingDoneId)}
                        onClick={() => handleToggleMemberDone(m.id, !isDone)}
                      >
                        {isDone ? (
                          <><CheckCircleIcon size={13} /><span>{t('gp.readinessStatusDone')}</span></>
                        ) : (
                          <span>{t('gp.readinessStatusPending')}</span>
                        )}
                      </button>
                    </div>
                  );
                })}

                {otherDependents.map(({ member: m, headNames, confirmedHeadNames, headDone, directlyDone }) => (
                  <div key={m.id} className="shell-readiness-row is-dependent" data-testid={`readiness-row-${m.id}`}>
                    <div className="shell-readiness-row-left">
                      <span className="member-dot" style={{ background: m.color || '#666' }} />
                      <div className="shell-readiness-row-info">
                        <span className="shell-readiness-row-name">{m.name}</span>
                        <span className="shell-readiness-row-sub">
                          {t('gp.readinessFollowsHead', { name: headNames })}
                        </span>
                      </div>
                    </div>
                    <button
                      type="button"
                      className={`shell-readiness-row-btn ${directlyDone || headDone ? 'is-done' : ''}`}
                      data-testid={`readiness-toggle-${m.id}`}
                      aria-pressed={directlyDone}
                      aria-label={`${m.name}: ${directlyDone ? t('gp.readinessStatusDone') : headDone ? t('gp.readinessCoveredBy', { name: confirmedHeadNames || headNames }) : t('gp.readinessStatusPending')}`}
                      disabled={Boolean(togglingDoneId)}
                      onClick={() => handleToggleMemberDone(m.id, !directlyDone)}
                    >
                      {directlyDone ? (
                        <><CheckCircleIcon size={13} /><span>{t('gp.readinessStatusDone')}</span></>
                      ) : headDone ? (
                        <><CheckCircleIcon size={13} /><span>{t('gp.readinessCoveredBy', { name: confirmedHeadNames || headNames })}</span></>
                      ) : (
                        <span>{t('gp.readinessStatusPending')}</span>
                      )}
                    </button>
                  </div>
                ))}
              </div>
            </div>
          </div>
        );
      })()}
      {doneExpensePrompt && (
        <div className="modal-backdrop" style={{ zIndex: 1100 }} onClick={() => setDoneExpensePrompt(null)}>
          <div
            className="modal"
            role="dialog"
            aria-modal="true"
            aria-label={t('gp.alreadyDoneTitle')}
            data-testid="already-done-expense-dialog"
            onClick={e => e.stopPropagation()}
            style={{ maxWidth: 400 }}
          >
            <div className="modal-header">
              <h2 className="modal-title">{t('gp.alreadyDoneTitle')}</h2>
              <button type="button" className="modal-close" onClick={() => setDoneExpensePrompt(null)} aria-label={t('common.close')}><CloseIcon size={16} /></button>
            </div>
            <p style={{ fontSize: '0.9rem', color: 'var(--text-dim)', lineHeight: 1.5, marginBottom: 18 }}>
              {t('gp.alreadyDoneMsg')}
            </p>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <button
                type="button"
                className="btn btn-primary"
                disabled={qaSaving}
                onClick={async () => {
                  const fn = doneExpensePrompt.onKeep;
                  setDoneExpensePrompt(null);
                  await fn();
                }}
              >
                {t('gp.alreadyDoneKeep')}
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                disabled={qaSaving}
                onClick={async () => {
                  const fn = doneExpensePrompt.onUncheck;
                  setDoneExpensePrompt(null);
                  await fn();
                }}
              >
                {t('gp.alreadyDoneUncheck')}
              </button>
              <button
                type="button"
                className="btn btn-ghost"
                style={{ width: '100%' }}
                onClick={() => setDoneExpensePrompt(null)}
              >
                {t('common.cancel')}
              </button>
            </div>
          </div>
        </div>
      )}
      {confirmDialog && (
        <ConfirmDialog
          title={confirmDialog.title}
          message={confirmDialog.message}
          confirmLabel={confirmDialog.confirmLabel}
          destructive={confirmDialog.destructive !== false}
          showTrash={Boolean(confirmDialog.showTrash)}
          onConfirm={async () => {
            const action = confirmDialog.action;
            setConfirmDialog(null);
            await action();
          }}
          onClose={() => setConfirmDialog(null)}
        />
      )}
      {showProfileEdit && (
        <ProfileEdit
          member={members?.find(m => m.id === actor.id) || actor}
          adapter={adapter}
          onClose={() => setShowProfileEdit(false)}
          onSaved={() => { setShowProfileEdit(false); if (onRefresh) onRefresh(); }}
        />
      )}
      {showImportMembers && (
        <ImportMembersModal
          members={members}
          adapter={adapter}
          onClose={() => setShowImportMembers(false)}
          onImported={() => { setShowImportMembers(false); if (onRefresh) onRefresh(); }}
        />
      )}
      {showAddExpense && (
        <AddExpense
          key={editingExpenseId || (duplicateExpenseId ? `dup-${duplicateExpenseId}` : (addExpenseDraft ? 'qa-draft' : 'new'))}
          members={members}
          subgroups={subgroups}
          baseCurrency={baseCurrency}
          currencyMode={currencyMode}
          expense={editingExpense || (duplicateExpenseId ? expenses?.find(e => e.id === duplicateExpenseId) : null)}
          isDuplicate={Boolean(duplicateExpenseId && !editingExpenseId)}
          initialDraft={!editingExpense && !duplicateExpenseId ? addExpenseDraft : null}
          adapter={adapter}
          features={features}
          actor={actor}
          onClose={() => { setShowAddExpense(false); setEditingExpenseId(null); setDuplicateExpenseId(null); setAddExpenseDraft(null); }}
          onSaved={() => {
            const fromQuickAdd = Boolean(addExpenseDraft);
            setShowAddExpense(false);
            setEditingExpenseId(null);
            setDuplicateExpenseId(null);
            setAddExpenseDraft(null);
            if (fromQuickAdd) {
              setQaDesc('');
              setQaAmt('');
              setQaError('');
              setQaShowPicker(false);
              setQaExpanded(false);
            }
            if (refreshLedger) refreshLedger();
          }}
          AttachmentManager={AttachmentManager}
          attachmentProps={{ ...attachmentProps, ...(editingExpense ? { expenseId: editingExpenseId } : {}) }}
        />
      )}
      {showSubgroupModal && (() => {
        const modalMembers = [...(members || [])];
        for (const m of sgAddedMembers) {
          if (!modalMembers.some(existing => existing.id === m.id)) modalMembers.push(m);
        }
        const selectedHeadNames = sgHeads
          .map(hid => modalMembers.find(m => m.id === hid)?.name)
          .filter(Boolean);

        const handleInlineAddMember = async () => {
          const trimmed = sgNewMemberName.trim();
          if (!trimmed || !adapter?.addMember) return;
          setSgError('');
          setSgAddingMember(true);
          try {
            const created = await adapter.addMember(trimmed);
            if (created && created.id) {
              setSgAddedMembers(prev => (prev.some(m => m.id === created.id) ? prev : [...prev, created]));
              setSgMembers(prev => (prev.includes(created.id) ? prev : [...prev, created.id]));
            }
            setSgNewMemberName('');
            if (onRefresh) onRefresh();
          } catch (err) {
            setSgError(err.message);
          } finally {
            setSgAddingMember(false);
          }
        };

        return (
        <div className="modal-backdrop" onClick={() => setShowSubgroupModal(false)}>
          <div className="modal" role="dialog" aria-modal="true" aria-label={editingSubgroup ? t('gp.subgroupModalEdit') : t('gp.subgroupModalNew')} onClick={e => e.stopPropagation()} style={{ maxWidth: 460 }}>
            <div className="modal-header">
              <h2 className="modal-title">{editingSubgroup ? t('gp.subgroupModalEdit') : t('gp.subgroupModalNew')}</h2>
              <button className="modal-close" onClick={() => setShowSubgroupModal(false)} aria-label={t('common.close')}><CloseIcon size={16} /></button>
            </div>
            {sgError && <div className="error" style={{ marginBottom: 12 }}>{sgError}</div>}
            <form onSubmit={async (ev) => {
              ev.preventDefault();
              setSgError('');
              if (!sgLabel.trim()) { setSgError(t('gp.subgroupErrLabel')); return; }
              if (sgMembers.length === 0) { setSgError(t('gp.subgroupErrMembers')); return; }
              setSgSaving(true);
              try {
                const payload = { label: sgLabel.trim(), member_ids: sgMembers, head_ids: sgHeads };
                if (editingSubgroup) {
                  await adapter.updateSubgroup(editingSubgroup.id, payload);
                } else {
                  await adapter.addSubgroup(payload);
                }
                setShowSubgroupModal(false);
                if (refreshLedger) refreshLedger();
              } catch (err) {
                setSgError(err.message);
              } finally {
                setSgSaving(false);
              }
            }}>
              <div className="form-group">
                <label className="form-label">{t('gp.subgroupLabel')}</label>
                <input
                  className="form-input"
                  placeholder={t('gp.subgroupLabelPh')}
                  value={sgLabel}
                  onChange={e => setSgLabel(e.target.value)}
                  maxLength={50}
                  autoFocus
                />
              </div>
              <div className="form-group">
                <label className="form-label">{t('gp.subgroupMembers')}</label>
                <div className="member-chips">
                  {modalMembers.map(m => {
                    const selected = sgMembers.includes(m.id);
                    return (
                      <span
                        key={m.id}
                        className={`member-chip ${selected ? 'selected' : ''}`}
                        style={{
                          background: selected ? m.color + '20' : 'var(--surface2)',
                          borderColor: selected ? m.color : 'transparent',
                          cursor: 'pointer',
                        }}
                        onClick={() => {
                          setSgMembers(prev => prev.includes(m.id) ? prev.filter(id => id !== m.id) : [...prev, m.id]);
                        }}
                      >
                        <span className="member-dot" style={{ background: m.color }} />
                        {m.name}
                      </span>
                    );
                  })}
                </div>
                {adapter?.addMember && (!rosterLocked || isAdmin) && (
                  <div style={{ display: 'flex', gap: 6, marginTop: 8 }}>
                    <input
                      className="form-input"
                      style={{ flex: 1, padding: '6px 10px', fontSize: '0.82rem' }}
                      placeholder={t('gp.addPersonPlaceholder')}
                      value={sgNewMemberName}
                      onChange={e => setSgNewMemberName(e.target.value)}
                      maxLength={30}
                      onKeyDown={e => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          handleInlineAddMember();
                        }
                      }}
                    />
                    <button
                      type="button"
                      className="btn btn-secondary btn-xs"
                      style={{ width: 'auto', whiteSpace: 'nowrap' }}
                      disabled={sgAddingMember || !sgNewMemberName.trim()}
                      onClick={handleInlineAddMember}
                    >
                      {sgAddingMember ? t('gp.adding') : t('gp.addMember')}
                    </button>
                  </div>
                )}
              </div>
              <div className="form-group">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                  <label className="form-label" style={{ marginBottom: 0 }}>
                    {t('gp.subgroupHeads')}
                  </label>
                  {sgHeads.length > 0 && (
                    <button
                      type="button"
                      className="btn btn-ghost btn-xs"
                      style={{ width: 'auto', fontSize: '0.72rem' }}
                      onClick={() => setSgHeads([])}
                    >
                      {t('gp.clear')}
                    </button>
                  )}
                </div>
                <div className="member-chips">
                  {modalMembers.map(m => {
                    const selected = sgHeads.includes(m.id);
                    return (
                      <span
                        key={m.id}
                        className={`member-chip ${selected ? 'selected' : ''}`}
                        style={{
                          background: selected ? m.color + '20' : 'var(--surface2)',
                          borderColor: selected ? m.color : 'transparent',
                          cursor: 'pointer',
                        }}
                        onClick={() => {
                          setSgHeads(prev => prev.includes(m.id) ? prev.filter(id => id !== m.id) : [...prev, m.id]);
                        }}
                      >
                        <span className="member-dot" style={{ background: m.color }} />
                        {m.name}
                      </span>
                    );
                  })}
                </div>
                <div style={{ fontSize: '0.76rem', color: 'var(--text-dim)', marginTop: 6 }}>
                  {selectedHeadNames.length === 0 ? (
                    t('gp.subgroupHeadsNone')
                  ) : selectedHeadNames.length === 1 ? (
                    t('gp.subgroupHeadsOne', { name: selectedHeadNames[0] })
                  ) : (
                    t('gp.subgroupHeadsMany', { names: selectedHeadNames.join(', ') })
                  )}
                </div>
              </div>
              <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 8 }}>
                <button type="button" className="btn btn-secondary" style={{ width: 'auto' }} onClick={() => setShowSubgroupModal(false)}>{t('common.cancel')}</button>
                <button type="submit" className="btn btn-primary" style={{ width: 'auto' }} disabled={sgSaving}>
                  {sgSaving ? t('common.saving') : editingSubgroup ? t('gp.saveSubgroup') : t('gp.createSubgroup')}
                </button>
              </div>
            </form>
          </div>
        </div>
        );
      })()}
      {showAddSettlement && (
        <AddSettlement
          members={members}
          debts={transactions || []}
          balances={balances}
          baseCurrency={baseCurrency}
          currencyMode={currencyMode}
          initialConvertCurrency={isSettleConverting ? settleTargetCurrency : null}
          initialConvertRate={isSettleConverting ? settleExchangeRate : ''}
          adapter={adapter}
          actor={actor}
          onClose={() => setShowAddSettlement(false)}
          onSaved={() => { setShowAddSettlement(false); if (refreshLedger) refreshLedger(); }}
        />
      )}
      {showAccessModal && features.admin && isAdmin && adapter.updateGroupSettings && (
        <div className="modal-backdrop" onClick={() => { setShowAccessModal(false); setAccessError(''); }}>
          <div className="modal" role="dialog" aria-modal="true" aria-label={t('gp.accessModalTitle')} onClick={e => e.stopPropagation()} style={{ maxWidth: 440 }}>
            <div className="modal-header">
              <div className="modal-title">{t('gp.accessModalTitle')}</div>
              <button type="button" className="modal-close" onClick={() => { setShowAccessModal(false); setAccessError(''); }} aria-label={t('common.close')}><CloseIcon size={16} /></button>
            </div>
            {accessError && <div className="error" role="alert" style={{ marginBottom: 12 }}>{accessError}</div>}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
                <div>
                  <div style={{ fontWeight: 600, fontSize: '0.88rem' }}>{t('home.retention')}</div>
                  <div style={{ fontSize: '0.76rem', color: 'var(--text-dim)' }}>
                    {group?.retention_mode === 'evergreen' ? t('admin.retentionSubEvergreen') : t('admin.retentionSub90')}
                  </div>
                </div>
                <button
                  type="button"
                  className="btn btn-secondary btn-xs"
                  style={{ width: 'auto' }}
                  disabled={accessBusy}
                  onClick={async () => {
                    const next = group?.retention_mode === 'evergreen' ? 'auto_archive' : 'evergreen';
                    setAccessBusy(true);
                    setAccessError('');
                    try { await adapter.updateGroupSettings({ retention_mode: next }); if (onRefresh) onRefresh(); }
                    catch (err) { setAccessError(err.message); }
                    finally { setAccessBusy(false); }
                  }}
                >
                  {group?.retention_mode === 'evergreen' ? t('admin.setAutoArchive90') : t('admin.setEvergreen')}
                </button>
              </div>

              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
                <div>
                  <div style={{ fontWeight: 600, fontSize: '0.88rem' }}>{t('admin.defaultLangLabel')}</div>
                  <div style={{ fontSize: '0.76rem', color: 'var(--text-dim)' }}>
                    {t('admin.defaultLangSub')}
                  </div>
                </div>
                <button
                  type="button"
                  className="btn btn-secondary btn-xs"
                  style={{ width: 'auto' }}
                  disabled={accessBusy}
                  onClick={async () => {
                    const next = group?.default_lang === 'zh' ? 'en' : 'zh';
                    setAccessBusy(true);
                    setAccessError('');
                    try { await adapter.updateGroupSettings({ default_lang: next }); if (onRefresh) onRefresh(); }
                    catch (err) { setAccessError(err.message); }
                    finally { setAccessBusy(false); }
                  }}
                >
                  {group?.default_lang === 'zh' ? t('home.langZh') : t('home.langEn')}
                </button>
              </div>

              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
                <div>
                  <div style={{ fontWeight: 600, fontSize: '0.88rem' }}>{t('admin.currencyModeLabel')}</div>
                  <div style={{ fontSize: '0.76rem', color: 'var(--text-dim)' }}>
                    {currencyMode === 'variable' ? t('admin.currencyModeVariableSub') : t('admin.currencyModeFixedSub')}
                  </div>
                </div>
                <button
                  type="button"
                  className="btn btn-secondary btn-xs"
                  style={{ width: 'auto' }}
                  disabled={accessBusy}
                  onClick={async () => {
                    setAccessBusy(true);
                    setAccessError('');
                    const next = currencyMode === 'variable' ? 'fixed' : 'variable';
                    try { await adapter.updateGroupSettings({ currency_mode: next }); if (onRefresh) onRefresh(); }
                    catch (err) { setAccessError(err.message); }
                    finally { setAccessBusy(false); }
                  }}
                >
                  {currencyMode === 'variable' ? t('admin.currencyModeVariable') : t('admin.currencyModeFixed')}
                </button>
              </div>

              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
                <div>
                  <div style={{ fontWeight: 600, fontSize: '0.88rem' }}>{t('admin.baseCurrencyLabel')}</div>
                  <div style={{ fontSize: '0.76rem', color: 'var(--text-dim)' }}>{t('admin.baseCurrencySub')}</div>
                </div>
                <select
                  className="form-input"
                  style={{ width: 'auto', minWidth: 96, padding: '4px 8px', fontSize: '0.82rem' }}
                  disabled={accessBusy}
                  value={baseCurrency}
                  onChange={async (e) => {
                    const nextCur = e.target.value;
                    if (nextCur === baseCurrency) return;
                    const applyChange = async () => {
                      setAccessBusy(true);
                      setAccessError('');
                      try { await adapter.updateGroupSettings({ base_currency: nextCur }); if (onRefresh) onRefresh(); }
                      catch (err) { setAccessError(err.message); }
                      finally { setAccessBusy(false); }
                    };
                    if ((expenses || []).length > 0 || (settlements || []).length > 0) {
                      askConfirm(
                        t('admin.baseCurrencyConfirmTitle'),
                        t('admin.baseCurrencyConfirmMsg', { from: baseCurrency, to: nextCur }),
                        applyChange,
                        t('common.confirm'),
                        { destructive: false }
                      );
                    } else {
                      await applyChange();
                    }
                  }}
                >
                  {!CURRENCIES.some(c => c.code === baseCurrency) && (
                    <option value={baseCurrency}>{baseCurrency}</option>
                  )}
                  {CURRENCIES.map(c => (
                    <option key={c.code} value={c.code}>{c.code} ({c.symbol.trim()})</option>
                  ))}
                </select>
              </div>

              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
                <div>
                  <div style={{ fontWeight: 600, fontSize: '0.88rem' }}>{t('admin.archiveStatus')}</div>
                  <div style={{ fontSize: '0.76rem', color: 'var(--text-dim)' }}>
                    {group?.is_archived ? t('admin.archivedMembers410') : t('admin.active')}
                  </div>
                </div>
                <button
                  type="button"
                  className="btn btn-secondary btn-xs"
                  style={{ width: 'auto' }}
                  disabled={accessBusy}
                  onClick={async () => {
                    setAccessBusy(true);
                    setAccessError('');
                    try {
                      if (group?.is_archived) await adapter.reopenGroup();
                      else await adapter.archiveGroup();
                      if (onRefresh) onRefresh();
                    } catch (err) { setAccessError(err.message); }
                    finally { setAccessBusy(false); }
                  }}
                >
                  {group?.is_archived ? (group?.retention_mode === 'evergreen' ? t('admin.reopenEvergreen') : t('admin.reopen90')) : t('admin.archiveNow')}
                </button>
              </div>

              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
                <div>
                  <div style={{ fontWeight: 600, fontSize: '0.88rem' }}>{t('admin.inviteLink')}</div>
                  <div style={{ fontSize: '0.76rem', color: 'var(--text-dim)' }}>
                    {group?.invite_enabled ? t('admin.enabledForMembers') : t('admin.paused')}
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 6 }}>
                  <button
                    type="button"
                    className="btn btn-secondary btn-xs"
                    style={{ width: 'auto' }}
                    disabled={accessBusy}
                    onClick={async () => {
                      setAccessBusy(true);
                      setAccessError('');
                      try { await adapter.updateGroupSettings({ invite_enabled: !group?.invite_enabled }); if (onRefresh) onRefresh(); }
                      catch (err) { setAccessError(err.message); }
                      finally { setAccessBusy(false); }
                    }}
                  >
                    {group?.invite_enabled ? t('admin.pauseInvites') : t('admin.resumeInvites')}
                  </button>
                  {adapter.rotateInvite && (
                    <button
                      type="button"
                      className="btn btn-secondary btn-xs"
                      style={{ width: 'auto' }}
                      disabled={accessBusy}
                      onClick={async () => {
                        setAccessBusy(true);
                        setAccessError('');
                        try { await adapter.rotateInvite(); if (onRefresh) onRefresh(); }
                        catch (err) { setAccessError(err.message); }
                        finally { setAccessBusy(false); }
                      }}
                    >
                      {t('admin.rotateLink')}
                    </button>
                  )}
                </div>
              </div>

              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
                <div>
                  <div style={{ fontWeight: 600, fontSize: '0.88rem' }}>{t('admin.memberRoster')}</div>
                  <div style={{ fontSize: '0.76rem', color: 'var(--text-dim)' }}>
                    {group?.roster_locked ? t('admin.rosterLockedDesc') : t('admin.rosterOpenDesc')}
                  </div>
                </div>
                <button
                  type="button"
                  className="btn btn-secondary btn-xs"
                  style={{ width: 'auto' }}
                  disabled={accessBusy}
                  onClick={async () => {
                    setAccessBusy(true);
                    setAccessError('');
                    try { await adapter.updateGroupSettings({ roster_locked: !group?.roster_locked }); if (onRefresh) onRefresh(); }
                    catch (err) { setAccessError(err.message); }
                    finally { setAccessBusy(false); }
                  }}
                >
                  {group?.roster_locked ? t('admin.unlockRoster') : t('admin.lockRoster')}
                </button>
              </div>

              {adapter.revokeGroupAccess && (
                <div style={{ borderTop: '1px solid var(--border)', paddingTop: 12, display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
                  <div>
                    <div style={{ fontWeight: 600, fontSize: '0.88rem' }}>{t('admin.resetAccess')}</div>
                    <div style={{ fontSize: '0.76rem', color: 'var(--text-dim)' }}>
                      {t('admin.resetAccessSub')}
                    </div>
                  </div>
                  <button
                    type="button"
                    className="btn btn-xs btn-danger-pill"
                    style={{ padding: '6px 12px' }}
                    disabled={accessBusy}
                    onClick={() => {
                      askConfirm(
                        t('admin.revokeConfirmTitle'),
                        t('admin.revokeConfirmMsg', { name: group?.name }),
                        async () => {
                          setAccessBusy(true);
                          setAccessError('');
                          try { await adapter.revokeGroupAccess(); if (onRefresh) onRefresh(); }
                          catch (err) { setAccessError(err.message); }
                          finally { setAccessBusy(false); }
                        },
                        t('admin.revokeConfirmBtn')
                      );
                    }}
                  >
                    {t('admin.revokeConfirmBtn')}
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default GroupPage;