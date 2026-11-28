// Silent background sync of todo reminders to the cloud reminder service.
// Failures are only logged; the app never breaks because of this module.

import { db } from './data/db.js';

const ENDPOINT = '/api/reminder';
const DEBOUNCE_MS = 1500;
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

  for (const todo of todos) {
    const dueDate = toDueDateKey(todo?.dueDate);
    if (!dueDate || dueDate < today) continue;

    items.push({
      id: todo.id,
      title: String(todo.title || '').slice(0, MAX_TITLE_LENGTH),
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
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ todos })
    });
    if (!res.ok) console.warn('[cloudReminders] sync failed', res.status);
  } catch (err) {
    console.warn('[cloudReminders] sync failed', err?.message || err);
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
  });
  window.addEventListener('focus', requestSync);
  window.addEventListener('pageshow', requestSync);
  window.addEventListener('todos-changed', requestSync);
}
