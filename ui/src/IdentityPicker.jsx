import { useState } from 'react';
import { useI18n } from './i18n';
import { BrandMarkIcon } from './Icons';

/**
 * Shared IdentityPicker — pure React, receives data and callbacks as props.
 *
 * Props:
 *   - members: array of { id, name, color }
 *   - title: string (group name displayed at top)
 *   - onReady: (member) => void — called with { id, name, color }
 *   - onAddMember: (name) => Promise<{ id, name, color }> — called when user joins as new member
 *   - onBack: () => void (optional) — called when user clicks "Back" button
 *   - allowJoin: bool (optional, default true) — hide "Or join as new" when roster is locked
 */
function IdentityPicker({ members, title, onReady, onAddMember, onBack, allowJoin = true }) {
  const { t } = useI18n();
  const [search, setSearch] = useState('');
  const [newName, setNewName] = useState('');
  const [newNameDirty, setNewNameDirty] = useState(false);
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState('');

  const trimmedSearch = search.trim();
  const q = trimmedSearch.toLowerCase();
  const filteredMembers = (members || []).filter(m => !q || String(m.name || '').toLowerCase().includes(q));
  const showSearch = (members?.length || 0) > 8;

  const handleSearchChange = (val) => {
    setSearch(val);
    if (allowJoin && !newNameDirty) {
      const nextTrim = val.trim();
      const hasMatch = nextTrim && (members || []).some(m => String(m.name || '').toLowerCase().includes(nextTrim.toLowerCase()));
      setNewName(nextTrim && !hasMatch ? nextTrim : '');
    }
  };

  const selectMember = (member) => {
    onReady(member);
  };

  const addAndSelect = async (e) => {
    e.preventDefault();
    if (!newName.trim()) return;
    setError('');
    setAdding(true);
    try {
      const member = await onAddMember(newName.trim());
      onReady(member);
    } catch (err) {
      setError(err.message);
    } finally {
      setAdding(false);
    }
  };

  return (
    <div className="modal-backdrop" style={{ zIndex: 300, alignItems: 'center' }}>
      <div className="modal" style={{ maxWidth: 420 }}>
        <div style={{ textAlign: 'center', marginBottom: 24 }}>
          <div className="icon-badge is-brand"><BrandMarkIcon size={26} /></div>
          <h1 className="modal-title" style={{ fontSize: '1.4rem', marginBottom: 2 }}>{title}</h1>
          <p style={{ color: 'var(--text-dim)', fontSize: '0.88rem' }}>{t('identity.whoAreYou')}</p>
        </div>

        {members?.length > 0 && (
          <div className="card" style={{ margin: '0 0 10px' }}>
            <div className="card-title">{t('identity.selectMember')}</div>
            {showSearch && (
              <input
                type="search"
                className="form-input"
                placeholder={t('identity.searchPh')}
                aria-label={t('identity.searchPh')}
                value={search}
                onChange={e => handleSearchChange(e.target.value)}
                style={{ position: 'sticky', top: 0, zIndex: 2, marginBottom: 8, background: 'var(--surface)' }}
              />
            )}
            <div className="identity-member-list">
              {filteredMembers.length === 0 ? (
                <div style={{ padding: '12px 4px', fontSize: '0.84rem', color: 'var(--text-dim)', textAlign: 'center' }}>
                  {t('identity.noMatches')}
                </div>
              ) : filteredMembers.map(m => (
                <button
                  key={m.id}
                  type="button"
                  className="identity-member-btn"
                  onClick={() => selectMember(m)}
                  aria-label={`Continue as ${m.name}`}
                >
                  <span className="member-dot" style={{ background: m.color }} />
                  <span style={{ flex: 1, fontWeight: 600 }}>{m.name}</span>
                  <span style={{ color: 'var(--text-muted)', fontSize: '0.8rem' }}>→</span>
                </button>
              ))}
            </div>
          </div>
        )}

        {allowJoin ? (
          <div className="card" style={{ margin: '0 0 14px' }}>
            <div className="card-title">{t('identity.orJoinNew')}</div>
            <form onSubmit={addAndSelect}>
              <div className="form-group">
                <input className="form-input" placeholder={t('identity.yourName')} value={newName}
                  onChange={e => { setNewName(e.target.value); setNewNameDirty(Boolean(e.target.value)); }} maxLength={30}
                  autoFocus={members?.length === 0} />
              </div>
              {error && <div className="error" style={{ margin: '0 0 10px' }}>{error}</div>}
              <button className="btn btn-primary" type="submit" disabled={adding || !newName.trim()}>
                {adding ? t('identity.joining') : t('identity.joinAs', { name: newName.trim() || '...' })}
              </button>
            </form>
          </div>
        ) : (
          <div className="card" style={{ margin: '0 0 14px', textAlign: 'center', color: 'var(--text-dim)', fontSize: '0.86rem' }}>
            {t('identity.lockedHint')}
          </div>
        )}

        {onBack && (
          <button className="btn btn-ghost" onClick={onBack} style={{ width: '100%', marginTop: 4 }}>
            ← {t('common.backHome')}
          </button>
        )}
      </div>
    </div>
  );
}

export default IdentityPicker;