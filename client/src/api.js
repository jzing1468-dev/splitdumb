export const API_BASE = '/splitdumb/api/v1';

/** Remove a group from the recent-groups list in localStorage. */
export function removeRecentGroup(code) {
  const saved = JSON.parse(localStorage.getItem('splitdumb_groups') || '[]');
  const filtered = saved.filter(g => g.code !== code);
  localStorage.setItem('splitdumb_groups', JSON.stringify(filtered));
}

export const AUTH_SERVICE = import.meta.env.VITE_AUTH_SERVICE || 'https://auth.johnzhong.win';

/** Clear session-related client state (not recent groups). */
export function clearAuthState() {
  localStorage.removeItem('splitdumb_actors');
  // Keep splitdumb_groups — those are local navigation history, not auth state
}

/** POST to the auth service logout endpoint. */
export function authLogout() {
  return fetch(`${API_BASE}/auth/logout`, { credentials: 'include', method: 'POST' });
}

// Get the selected member for a group from localStorage
export function getSelectedMember(groupCode) {
  const map = JSON.parse(localStorage.getItem('splitdumb_actors') || '{}');
  return map[groupCode] || null; // { id, name }
}

export function setSelectedMember(groupCode, member) {
  const map = JSON.parse(localStorage.getItem('splitdumb_actors') || '{}');
  map[groupCode] = member;
  localStorage.setItem('splitdumb_actors', JSON.stringify(map));
}

export function clearSelectedMember(groupCode) {
  const map = JSON.parse(localStorage.getItem('splitdumb_actors') || '{}');
  delete map[groupCode];
  localStorage.setItem('splitdumb_actors', JSON.stringify(map));
}

async function request(url, options = {}) {
  const { headers: customHeaders, ...rest } = options;
  const headers = {
    'Content-Type': 'application/json',
    ...customHeaders,
  };
  const res = await fetch(`${API_BASE}${url}`, {
    headers,
    credentials: 'include',
    ...rest,
  });
  // Body may not be JSON (proxy 502 HTML page, empty body) — never throw
  // SyntaxError instead of the real HTTP status.
  let data = null;
  try {
    data = await res.json();
  } catch {
    // Non-JSON body: keep null and fall through to the status check.
  }
  if (!res.ok) {
    const err = new Error((data && data.error) || `HTTP ${res.status}`);
    err.status = res.status;
    // Full parsed error body so 409 handlers can read err.body.stay /
    // err.body.plan / err.body.item / err.body.list (and .note below).
    if (data) err.body = data;
    // 409 revision conflicts carry the current server note
    if (data && data.note) err.note = data.note;
    throw err;
  }
  return data;
}

// Attach X-Member-Id if we have a selected member for this group
async function memberRequest(groupCode, url, options = {}) {
  const actor = getSelectedMember(groupCode);
  const headers = { ...options.headers };
  if (actor && actor.id) headers['X-Member-Id'] = actor.id;
  return request(url, { ...options, headers });
}

export const api = {
  me: () => request('/auth/me'),

  createGroup: (name, opts = {}) => request('/groups', { method: 'POST', body: JSON.stringify({ name, ...opts }) }),
  getGroup: (code) => request(`/groups/${code}`),
  deleteGroup: (code) => request(`/groups/${code}`, { method: 'DELETE' }),
  // memberRequest so the rename is attributed to the acting member in the audit log
  updateGroup: (code, data) => memberRequest(code, `/groups/${code}`, { method: 'PATCH', body: JSON.stringify(data) }),
  updateGroupSettings: (code, data) => request(`/groups/${code}/settings`, { method: 'PATCH', body: JSON.stringify(data) }),
  archiveGroup: (code) => request(`/groups/${code}/archive`, { method: 'POST' }),
  reopenGroup: (code) => request(`/groups/${code}/reopen`, { method: 'POST' }),
  rotateInvite: (code) => request(`/groups/${code}/invite/rotate`, { method: 'POST' }),
  revokeGroupAccess: (code) => request(`/groups/${code}/access/revoke`, { method: 'POST' }),

  getInviteStatus: (token) => request(`/invite/${encodeURIComponent(token)}/status`),
  redeemInvite: (token) => request(`/invite/${encodeURIComponent(token)}/redeem`, { method: 'POST' }),

  addMember: (code, name) => memberRequest(code, `/groups/${code}/members`, { method: 'POST', body: JSON.stringify({ name }) }),
  editMember: (code, id, data) => memberRequest(code, `/groups/${code}/members/${id}`, { method: 'PATCH', body: JSON.stringify(data) }),
  removeMember: (code, id, force = false) => memberRequest(code, `/groups/${code}/members/${id}${force ? '?force=true' : ''}`, { method: 'DELETE' }),

  addSubgroup: (code, data) => memberRequest(code, `/groups/${code}/subgroups`, { method: 'POST', body: JSON.stringify(data) }),
  updateSubgroup: (code, id, data) => memberRequest(code, `/groups/${code}/subgroups/${id}`, { method: 'PATCH', body: JSON.stringify(data) }),
  deleteSubgroup: (code, id) => memberRequest(code, `/groups/${code}/subgroups/${id}`, { method: 'DELETE' }),

  addExpense: (code, data) => memberRequest(code, `/groups/${code}/expenses`, { method: 'POST', body: JSON.stringify(data) }),
  editExpense: (code, id, data) => memberRequest(code, `/groups/${code}/expenses/${id}`, { method: 'PATCH', body: JSON.stringify(data) }),
  deleteExpense: (code, id) => memberRequest(code, `/groups/${code}/expenses/${id}`, { method: 'DELETE' }),
  getExchangeRate: (from, to) => request(`/exchange-rate?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`),

  addSettlement: (code, data) => memberRequest(code, `/groups/${code}/settlements`, { method: 'POST', body: JSON.stringify(data) }),
  confirmSettlement: (code, id, status) => memberRequest(code, `/groups/${code}/settlements/${id}`, { method: 'PATCH', body: JSON.stringify({ status }) }),
  cancelSettlement: (code, id) => memberRequest(code, `/groups/${code}/settlements/${id}`, { method: 'DELETE' }),

  getAuditLog: (code, limit) => request(`/groups/${code}/audit?limit=${limit || 50}`),

  addNote: (code, data) => memberRequest(code, `/groups/${code}/notes`, { method: 'POST', body: JSON.stringify(data) }),
  editNote: (code, id, data) => memberRequest(code, `/groups/${code}/notes/${id}`, { method: 'PATCH', body: JSON.stringify(data) }),
  deleteNote: (code, id) => memberRequest(code, `/groups/${code}/notes/${id}`, { method: 'DELETE' }),

  // Group info (stay / travel plans / shared lists). See the shared API contract:
  // datetimes are LOCAL wall-clock 'YYYY-MM-DDTHH:mm' or date-only strings.
  getGroupInfo: (code) => request(`/groups/${code}/info`),
  saveStay: (code, data) => memberRequest(code, `/groups/${code}/stay`, { method: 'PUT', body: JSON.stringify(data) }),
  deleteStay: (code) => memberRequest(code, `/groups/${code}/stay`, { method: 'DELETE' }),
  saveTravelPlan: (code, memberId, data) => memberRequest(code, `/groups/${code}/travel-plans/${memberId}`, { method: 'PUT', body: JSON.stringify(data) }),
  deleteTravelPlan: (code, memberId) => memberRequest(code, `/groups/${code}/travel-plans/${memberId}`, { method: 'DELETE' }),
  addList: (code, data) => memberRequest(code, `/groups/${code}/lists`, { method: 'POST', body: JSON.stringify(data) }),
  updateList: (code, id, data) => memberRequest(code, `/groups/${code}/lists/${id}`, { method: 'PATCH', body: JSON.stringify(data) }),
  deleteList: (code, id) => memberRequest(code, `/groups/${code}/lists/${id}`, { method: 'DELETE' }),
  addItem: (code, listId, data) => memberRequest(code, `/groups/${code}/lists/${listId}/items`, { method: 'POST', body: JSON.stringify(data) }),
  updateItem: (code, itemId, data) => memberRequest(code, `/groups/${code}/items/${itemId}`, { method: 'PATCH', body: JSON.stringify(data) }),
  deleteItem: (code, itemId) => memberRequest(code, `/groups/${code}/items/${itemId}`, { method: 'DELETE' }),

  adminGroups: () => request('/admin/groups'),

  // Attachment APIs
  getAttachments: (code, expenseId) => request(`/groups/${code}/expenses/${expenseId}/attachments`),
  uploadAttachment: async (code, expenseId, file) => {
    const actor = getSelectedMember(code);
    const headers = {};
    if (actor && actor.id) headers['X-Member-Id'] = actor.id;
    const formData = new FormData();
    formData.append('receipt', file);
    const res = await fetch(`${API_BASE}/groups/${code}/expenses/${expenseId}/attachments`, {
      method: 'POST',
      headers,
      credentials: 'include',
      body: formData,
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Upload failed');
    return data;
  },
  deleteAttachment: (code, id) => memberRequest(code, `/groups/${code}/attachments/${id}`, { method: 'DELETE' }),

  // Settlement evidence attachment APIs
  uploadSettlementAttachment: async (code, settlementId, file) => {
    const actor = getSelectedMember(code);
    const headers = {};
    if (actor && actor.id) headers['X-Member-Id'] = actor.id;
    const formData = new FormData();
    formData.append('evidence', file);
    const res = await fetch(`${API_BASE}/groups/${code}/settlements/${settlementId}/attachments`, {
      method: 'POST',
      headers,
      credentials: 'include',
      body: formData,
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Upload failed');
    return data;
  },
  deleteSettlementAttachment: (code, id) => memberRequest(code, `/groups/${code}/settlement-attachments/${id}`, { method: 'DELETE' }),
  getSettlementAttachmentUrl: (code, id) => `${API_BASE}/groups/${code}/settlement-attachments/${id}/file`,
};