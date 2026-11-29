// Silent background sync of todo reminders to the cloud reminder service.
// Failures are only logged; the app never breaks because of this module.

import { db } from './data/db.js';

const ENDPOINT = '/api/reminder';

// JSON.stringify writes non-ASCII characters as raw UTF-8 bytes. Sending them
// as a string body can be read as Latin-1 and the text gets mangled, so every
// non-ASCII character is escaped and the body stays ASCII.
function asciiJson(value) {
  return JSON.stringify(value).replace(/[\u007f-\uffff]/g, (ch) =>
    '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0')
  );
}
const DEBOUNCE_MS = 500;
const INITIAL_DELAY_MS = 800;
const MAX_TITLE_LENGTH = 200;
const DATE_ONLY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

let started = false;
let timerId = 0;

function localDateKey(date) {
  const yyyy = String(date.getFullYear());
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

function todayKey() {
  return localDateKey(new Date());
}

// Stored due dates are ISO strings in local time; the API expects YYYY-MM-DD.
function toDueDateKey(value) {
  if (typeof value !== 'string' || !value) return null;
  if (DATE_ONLY_PATTERN.test(value)) return value;

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return localDateKey(date);
}

export async function collect() {
  await db.ready();
  const todos = await db.todos.listActive();
  const today = todayKey();
  const items = [];

  const projectNames = new Map();
  for (const project of await db.projects.list()) {
    if (!project?.id) continue;
    projectNames.set(project.id, String(project.name || ''));
  }

  for (const todo of todos) {
    const dueDate = toDueDateKey(todo?.dueDate);
    if (!dueDate || dueDate < today) continue;

    // Inbox todos have no projectId and therefore no project name.
    const projectName = todo.projectId ? projectNames.get(todo.projectId) || '' : '';

    items.push({
      id: todo.id,
      title: String(todo.title || '').slice(0, MAX_TITLE_LENGTH),
      projectName,
      dueDate,
      dueTime: todo.dueTime || null
    });
  }

  return items;
}

export async function sync() {
  try {
    const todos = await collect();
    const res = await fetch(ENDPOINT, {
      method: 'POST',
      headers: { 'content-type': 'application/json; charset=utf-8' },
      body: asciiJson({ todos })
    });
    const data = await res.json().catch(() => null);
    if (!res.ok) {
      console.warn('[cloudReminders] sync failed', res.status, data);
    } else if (data && data.skipped) {
      console.warn('[cloudReminders] scheduled', data.scheduled, 'skipped', data.skipped, data.skippedReasons);
    }
  } catch (err) {
    console.warn('[cloudReminders] sync failed', err?.message || err);
  }
}

// Last-chance send for a pending sync while the page is being closed or hidden.
// Clears the debounce timer first so the same payload is never sent twice.
async function flush() {
  if (!timerId) return;
  clearTimeout(timerId);
  timerId = 0;

  try {
    const body = asciiJson({ todos: await collect() });
    const sent = navigator.sendBeacon
      ? navigator.sendBeacon(ENDPOINT, new Blob([body], { type: 'application/json; charset=utf-8' }))
      : false;
    if (sent) return;

    await fetch(ENDPOINT, {
      method: 'POST',
      headers: { 'content-type': 'application/json; charset=utf-8' },
      body,
      keepalive: true
    });
  } catch (err) {
    console.warn('[cloudReminders] flush failed', err?.message || err);
  }
}

function requestSync() {
  if (timerId) clearTimeout(timerId);
  timerId = window.setTimeout(() => {
    timerId = 0;
    sync();
  }, DEBOUNCE_MS);
}

function initialSync() {
  if (timerId) clearTimeout(timerId);
  timerId = 0;
  sync();
}

export function initCloudReminders() {
  if (started) return;
  started = true;

  window.setTimeout(initialSync, INITIAL_DELAY_MS);

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') requestSync();
    else flush();
  });
  window.addEventListener('focus', requestSync);
  window.addEventListener('pageshow', requestSync);
  window.addEventListener('pagehide', flush);
  window.addEventListener('todos-changed', requestSync);
}
