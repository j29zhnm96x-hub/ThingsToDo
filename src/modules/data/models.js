// Core data models. Keep these as plain objects for easy export/import.

export const Priority = {
  URGENT: 'URGENT',
  P0: 'P0',
  P1: 'P1',
  P2: 'P2',
  P3: 'P3'
};

function uuid() {
  // iOS should support crypto.randomUUID in modern versions, but keep a fallback.
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  const rnd = () => Math.floor((1 + Math.random()) * 0x10000).toString(16).slice(1);
  return `${rnd()}${rnd()}-${rnd()}-${rnd()}-${rnd()}-${rnd()}${rnd()}${rnd()}`;
}

export function nowIso() {
  return new Date().toISOString();
}

export function newProject({ name, type = 'default', parentId = null, useSuggestions = false, enableQtyUnits = false, keepCompletedItems = false, defaultUnit = null, mergeDuplicates = false, resetInterval = null, resetDay = null, autoLinkInbox = false }) {
  const t = nowIso();
  return {
    id: uuid(),
    name: name.trim(),
    type,
    parentId, // Parent project ID if it is a sub-project
    showInInbox: false,
    useSuggestions: !!useSuggestions,
    enableQtyUnits: !!enableQtyUnits,
    keepCompletedItems: !!keepCompletedItems,
    defaultUnit: defaultUnit || null,
    mergeDuplicates: !!mergeDuplicates,
    resetInterval: resetInterval || null, // null | 'daily' | 'weekly' | 'monthly'
    resetDay: resetDay != null ? resetDay : null, // weekly: 0-6 (0=Sun); monthly: 1-31
    lastResetDate: null, // 'YYYY-MM-DD' of last reset
    autoLinkInbox: !!autoLinkInbox, // link to Inbox automatically when active items exist
    createdAt: t,
    updatedAt: t,
    sortOrder: t // default: by created time
  };
}

export function newTodo({ title, projectId, pageId = null }) {
  const t = nowIso();
  return {
    id: uuid(),
    title: title.trim(),
    notes: '',
    priority: Priority.P2,
    dueDate: null,
    dueTime: null,
    completed: false,
    completedAt: null,
    projectId: projectId ?? null,
    pageId: pageId ?? null,
    archived: false,
    archivedAt: null,
    archivedFromProjectId: null,
    showInInbox: false,
    inboxBefore: null, // null = never, 0 = on due date, N = N days before
    order: 0,
    // Recurrence fields
    recurrenceType: null, // 'daily' | 'weekly' | 'monthly' | 'yearly' | null
    recurrenceDetails: null, // { days: [0,1,2...], type: 'date'|'weekday', value: number }
    recurrenceEndType: 'never', // 'never' | 'date' | 'occurrences'
    recurrenceEndValue: null, // ISO date string or number of occurrences
    recurrenceCount: 0, // Number of times this has recurred
    seriesId: null, // UUID linking all instances in a series
    isRecurringInstance: false, // True if this was auto-created from recurrence
    itemQuantity: null, // number — for checklist items (e.g. 2)
    itemUnit: null,     // string — for checklist items (e.g. "kg", "pcs")
    createdAt: t,
    updatedAt: t
  };
}

export function newAttachment({ todoId, blob, name, type, thumb = null }) {
  return {
    id: uuid(),
    todoId,
    name: name || 'image',
    type: type || blob.type || 'application/octet-stream',
    blob,
    thumb,
    createdAt: nowIso()
  };
}

export function newVoiceMemo({ title, projectId, blob, duration }) {
  const t = nowIso();
  return {
    id: uuid(),
    title: title?.trim() || 'Voice Memo',
    projectId: projectId ?? null,
    blob,
    duration: duration || 0, // in seconds
    showInInbox: false,
    order: 0,
    createdAt: t,
    updatedAt: t
  };
}

export function newChecklistPage({ projectId, name = '', defaultUnit = null }) {
  const t = nowIso();
  return {
    id: uuid(),
    projectId,
    name: name.trim(),
    order: 0,
    defaultUnit: defaultUnit || null,
    createdAt: t,
    updatedAt: t
  };
}

export function newProjectNote({ projectId, text = '', xPct = 0.5, yPct = 0.5 }) {
  const t = nowIso();
  return {
    id: uuid(),
    projectId,
    text: text.trim(),
    xPct,
    yPct,
    createdAt: t,
    updatedAt: t
  };
}

export { uuid as generateId };
