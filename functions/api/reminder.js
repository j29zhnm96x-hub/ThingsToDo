// Pages Function: server-side proxy for the reminder API.
// The API key stays in env and never reaches the browser.

const ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

const MAX_TODOS = 500;
const MAX_TITLE_LENGTH = 200;
const MAX_TEXT_LENGTH = 200;
const DEFAULT_REMINDER_TIME = '09:00';
const REMINDER_ID_PREFIX = 'todo_';
const LOCAL_TIME_ZONE = 'Europe/Zagreb';
const BATCH_SIZE = 20;
const GRACE_MINUTES = 24 * 60;
// A sync that arrives with an incomplete list must not wipe every reminder:
// only reminders older than this are treated as stale and removed.
const STALE_KEEP_DAYS = 7;
const GRACE_SHIFT_MINUTES = 1;

// JSON.stringify writes non-ASCII characters as raw UTF-8 bytes. Sending them
// as a string body can be decoded as Latin-1 and the text gets mangled, so
// every non-ASCII character is escaped and the body stays ASCII.
function asciiJson(value) {
  return JSON.stringify(value).replace(/[\u007f-\uffff]/g, (ch) =>
    '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0')
  );
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store'
    }
  });
}

function isSameOrigin(request) {
  const origin = request.headers.get('Origin');
  if (!origin) return true;
  try {
    return new URL(origin).host === new URL(request.url).host;
  } catch {
    return false;
  }
}

function localDateKey(date) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: LOCAL_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(date);
}

function localTimeKey(date) {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: LOCAL_TIME_ZONE,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    hourCycle: 'h23'
  }).format(date);
}

function resolveDefaultTime(env) {
  const configured = env?.REMINDER_TIME;
  return TIME_PATTERN.test(configured || '') ? configured : DEFAULT_REMINDER_TIME;
}

// Minutes from nowLocal to at (both "YYYY-MM-DDTHH:MM" in the local time zone).
function minutesUntil(at, nowLocal) {
  const target = Date.parse(`${at}:00Z`);
  const base = Date.parse(`${nowLocal}:00Z`);
  if (Number.isNaN(target) || Number.isNaN(base)) return null;
  return (target - base) / 60000;
}

// A moment slightly in the future, expressed like nowLocal.
function shiftLocalKey(date, minutes) {
  const shifted = new Date(date.getTime() + minutes * 60000);
  return `${localDateKey(shifted)}T${localTimeKey(shifted)}`;
}

// "Project -> Title (HH:MM)" - the project prefix and the time suffix are optional.
function buildText(projectName, title, time) {
  const prefix = projectName ? projectName + ' \u2192 ' : '';
  const suffix = time ? ` (${time})` : '';
  // The due time is the part that must always survive: a long title is cut first.
  const room = MAX_TEXT_LENGTH - prefix.length - suffix.length;
  const body = room > 0 ? String(title).slice(0, room) : '';
  const text = prefix + body + suffix;
  return text.length > MAX_TEXT_LENGTH ? text.slice(0, MAX_TEXT_LENGTH) : text;
}

// Maps todo_<id> -> { text, at } for reminders that are still in the future.
function buildDesired(todos, defaultTime, nowLocal, now, skipped, nextAtById) {
  const desired = new Map();
  if (!Array.isArray(todos)) return desired;

  for (const todo of todos.slice(0, MAX_TODOS)) {
    if (!todo || typeof todo !== 'object') continue;

    const id = typeof todo.id === 'string' ? todo.id : '';
    if (!ID_PATTERN.test(id)) { skipped.push('bad_id'); continue; }

    const dueDate = typeof todo.dueDate === 'string' ? todo.dueDate : '';
    if (!DATE_PATTERN.test(dueDate)) { skipped.push('bad_date'); continue; }

    const title = String(todo.title ?? '').trim().slice(0, MAX_TITLE_LENGTH);
    if (!title) { skipped.push('empty_title'); continue; }

    const projectName = String(todo.projectName ?? '').trim();

    // The effective reminder time: the due time the user set, else the default.
    const time = TIME_PATTERN.test(todo.dueTime || '') ? todo.dueTime : defaultTime;
    const at = `${dueDate}T${time}`;

    // A sync can land right after the due minute: keep those, shifted just ahead.
    let scheduleAt = at;
    if (at <= nowLocal) {
      const late = minutesUntil(at, nowLocal);
      if (late === null || late < -GRACE_MINUTES) { skipped.push('past_due'); continue; }
      scheduleAt = shiftLocalKey(now, GRACE_SHIFT_MINUTES);
    }

    // The text keeps the original due time, not the shifted schedule time.
    const text = buildText(projectName, title, time);
    const reminderId = REMINDER_ID_PREFIX + id;
    const existingNextAt = nextAtById.get(reminderId);
    // A reminder that is already scheduled for the future keeps its time:
    // re-shifting it on every sync would postpone it forever.
    if (existingNextAt !== undefined && existingNextAt > now.getTime()) {
      desired.set(reminderId, { text, at: null, keep: true });
      continue;
    }
    desired.set(reminderId, { text, at: scheduleAt });
  }

  return desired;
}

function apiBase(env) {
  const url = String(env?.REMINDERS_URL || '').replace(/\/+$/, '');
  const key = env?.REMINDERS_KEY;
  if (!url || !key) throw new Error('reminder_api_not_configured');
  return { url, key };
}

async function callApi(env, path, payload) {
  const { url, key } = apiBase(env);
  const headers = { 'x-api-key': key };
  const init = { method: payload === undefined ? 'GET' : 'POST', headers };

  if (payload !== undefined) {
    // Send explicit UTF-8 bytes: a plain string body is read as Latin-1
    // by the receiving Worker and non-ASCII characters get mangled.
    headers['content-type'] = 'application/json; charset=utf-8';
    init.body = asciiJson(payload);
  }

  return fetch(url + path, init);
}

function extractList(data) {
  if (Array.isArray(data)) return data;
  if (Array.isArray(data?.reminders)) return data.reminders;
  if (Array.isArray(data?.items)) return data.items;
  return [];
}

async function fetchExistingIds(env) {
  const res = await callApi(env, '/list');
  if (!res.ok) throw new Error(`list_failed_${res.status}`);

  const data = await res.json().catch(() => null);
  const entries = extractList(data);
  const ids = entries
    .map((entry) => (typeof entry === 'string' ? entry : entry?.id ?? entry?.reminder?.id ?? null))
    .filter((id) => typeof id === 'string');
  const nextAtById = new Map();
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object') continue;
    const id = entry.id ?? entry.reminder?.id;
    const nextAt = Number(entry.nextAt);
    if (typeof id === 'string' && Number.isFinite(nextAt)) nextAtById.set(id, nextAt);
  }
  return { ids, nextAtById };
}

async function sendAll(tasks) {
  const results = [];
  for (let i = 0; i < tasks.length; i += BATCH_SIZE) {
    const batch = tasks.slice(i, i + BATCH_SIZE);
    const settled = await Promise.allSettled(batch.map((task) => task()));
    results.push(...settled);
  }
  return results;
}

function countOk(results) {
  return results.filter((entry) => entry.status === 'fulfilled' && entry.value?.ok).length;
}

function hasFailure(results) {
  return results.some((entry) => entry.status === 'rejected' || !entry.value?.ok);
}

export async function onRequest(context) {
  const { request, env } = context;

  try {
    if (request.method !== 'POST') return json({ ok: false, error: 'method_not_allowed' }, 405);
    if (!isSameOrigin(request)) return json({ ok: false, error: 'forbidden' }, 403);

    let body = null;
    try {
      body = await request.json();
    } catch {
      body = null;
    }

    const now = new Date();
    const nowLocal = `${localDateKey(now)}T${localTimeKey(now)}`;
    const skipped = [];
    const { ids: existing, nextAtById } = await fetchExistingIds(env);
    const desired = buildDesired(body?.todos, resolveDefaultTime(env), nowLocal, now, skipped, nextAtById);
    const staleBefore = now.getTime() - STALE_KEEP_DAYS * 24 * 60 * 60 * 1000;
    const stale = existing.filter((id) => {
      if (!id.startsWith(REMINDER_ID_PREFIX) || desired.has(id)) return false;
      const nextAt = nextAtById.get(id);
      // Unknown time: keep it, we cannot prove it is stale.
      if (nextAt === undefined) return false;
      return nextAt < staleBefore;
    });

    const removeResults = await sendAll(stale.map((id) => () => callApi(env, '/rm', { id })));
    const addResults = await sendAll(
      [...desired]
        .filter(([, item]) => !item.keep)
        .map(([id, item]) => () =>
          callApi(env, '/add', { id, text: item.text, type: 'once', at: item.at })
        )
    );

    const scheduled = countOk(addResults);
    const removed = countOk(removeResults);
    const failed = hasFailure(removeResults) || hasFailure(addResults);

    return json({ ok: !failed, scheduled, removed, skipped: skipped.length, skippedReasons: skipped }, failed ? 502 : 200);
  } catch {
    return json({ ok: false, error: 'reminder_sync_failed' }, 500);
  }
}
