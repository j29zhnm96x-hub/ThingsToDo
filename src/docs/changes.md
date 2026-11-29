# Changes

Append-only log. One block per change.

## CHG-2026-11-28-01 - Cloud reminders + per-todo time

- **System:** reminders / data model / smart add
- **Summary:** Every active todo with a due date now gets a Telegram reminder delivered by the external Cloudflare Worker (group "Podsjetnik"), so reminders fire even when the phone and PC are off. Todos gained an optional due time (HH:MM, 24h). AI Smart Add fills the time only when the user states an explicit clock time.
- **Files:**
  - `functions/api/reminder.js` (new) - same-origin proxy + reconcile of reminders
  - `src/modules/cloudReminders.js` (new) - silent debounced client sync
  - `src/modules/data/models.js` - `dueTime` in `newTodo()`
  - `src/modules/data/db.js` - emits `todos-changed` after put/delete
  - `src/main.js` - `initCloudReminders()`
  - `src/modules/logic/recurrence.js` - next instance copies `dueTime`
  - `src/modules/ui/todoEditor.js` - time input next to due date
  - `src/modules/ui/todoInfo.js` - `withDueTime()` helper + detail display
  - `src/modules/ui/todoList.js` - due tag shows the time
  - `src/modules/logic/aiClient.js` - dueTime rule + schema + response mapping
  - `src/modules/ui/smartAdd.js` - preview + apply carry dueTime
  - `src/modules/utils/i18n.js` - `dueTime` label in en/hr/it/de/es
  - `src/modules/version.js` - 1.0.4, SW_BUILD 12
  - `sw.js` - cache v52, precache version.js + cloudReminders.js
  - `src/docs/codebase_manual.md` - new "Cloud reminders sync" section
  - `.gitignore` - ignores `.wrangler/`, `.dev.vars`
- **External:** reminder Worker `C:\Agent\cloud-reminders\src\worker.js` now accepts an optional client id on `POST /add` (`/^todo_[A-Za-z0-9_-]{8,80}$/`) with replace semantics, so repeated syncs never duplicate reminders.
- **Reason:** reminders that survive a powered-off device, plus a precise time per task.
- **Risk:** first sync schedules a reminder for every active future todo at once (expected). Pages env vars `REMINDERS_URL`, `REMINDERS_KEY`, `REMINDER_TIME` must exist or the endpoint returns 500 and the client only logs a warning. Sync does not run offline.
- **Test steps:**
  1. Local: `wrangler pages dev . --port 8788`, POST `/api/reminder` with a future todo, confirm `todo_<id>` in the Worker `/list`, then POST an empty list and confirm removal.
  2. Live: todo due in 2 minutes -> Telegram message arrives in "Podsjetnik"; complete it -> reminder removed.
  3. Editor: set date + time, clear the date -> time clears, save keeps `dueTime` null.
  4. Smart Add: "sastanak u 17:30 sutra" -> date tomorrow + 17:30; "kupi mlijeko" -> no time.
  5. Export/import a todo with a time -> time survives.

## CHG-2026-11-29-01 - Reminder reliability (late sync, relative times)

- **System:** cloud reminders / smart add
- **Summary:** Reminders created minutes before they are due were being lost. The change-triggered sync is now 500 ms and is flushed with a beacon when the page is hidden or unloaded, the AI prompt carries the current local time so "za 5 minuta" resolves to a real clock time with a date, and the server re-schedules entries that arrive up to 5 minutes late instead of silently dropping them.
- **Files:**
  - `src/modules/cloudReminders.js` - debounce 500 ms, `flush()` via sendBeacon on pagehide / hidden
  - `src/modules/logic/aiClient.js` - current local time in the prompt, relative-time rule
  - `functions/api/reminder.js` - 5-minute grace window, schedules at now + 1 min
  - `src/modules/version.js` - 1.0.5, SW_BUILD 13
- **Reason:** field report - a reminder due in 5 minutes never arrived.
- **Risk:** a reminder that arrives late now fires one minute after the sync instead of not at all; entries older than 5 minutes are still skipped, so there is no backlog flush.
- **Test steps:** create a todo due in 3 minutes with a time, close the app immediately -> Telegram message still arrives; "podsjetnik za 5 minuta" -> sets today + the computed time; todo due yesterday -> no reminder.

## CHG-2026-11-29-02 - Late reminders and visible diagnostics

- **System:** cloud reminders
- **Summary:** Reminders whose time had already passed were dropped silently. The server now keeps any reminder that is at most 24 hours late and re-schedules it, and both server and client report what was skipped instead of answering "ok" with nothing scheduled. The Cloudflare Worker was redeployed so reminder ids are honoured and a repeated sync replaces the reminder instead of adding a duplicate.
- **Files:** `functions/api/reminder.js` (grace window 5 min -> 24 h, `skipped` count + reasons, debug hook removed), `src/modules/cloudReminders.js` (logs the server answer), `src/modules/version.js` (1.0.6, SW_BUILD 14)
- **External:** `C:\Agent\cloud-reminders` redeployed (version 7a314463).
- **Reason:** field report - a todo due at 12:03 was synced at 12:11 and never reminded.
- **Risk:** a reminder that is up to 24 h late now fires shortly after the sync instead of being dropped; reminders older than that are still skipped, so no backlog flush.
- **Test steps:** set a todo to a time that already passed -> it is now scheduled and fires; two syncs of the same todo -> exactly one reminder in the Worker list; a todo due yesterday -> still no reminder.

## CHG-2026-11-29-03 - Richer reminder text

- **System:** cloud reminders
- **Summary:** Reminder messages now show the project, the task and the due time: "Kupovina → Mlijeko 2 l (12:03)". Todos without a project show only the task and time.
- **Files:** `src/modules/cloudReminders.js` (collect() sends projectName), `functions/api/reminder.js` (buildText), `src/modules/version.js` (1.0.8, SW_BUILD 16)
- **Reason:** the reminder text alone did not say which list the task belonged to.
- **Risk:** a title longer than the remaining room is shortened; the due time always survives.
- **Test steps:** sync a todo in a project -> message "Projekt → naziv (HH:MM)"; sync an Inbox todo -> "naziv (HH:MM)".

## CHG-2026-11-29-04 - UTF-8 safe JSON bodies

- **System:** cloud reminders
- **Summary:** JSON bodies are now sent as pure ASCII with every non-ASCII character escaped, so text with accents or symbols survives every hop unchanged.
- **Files:** `functions/api/reminder.js` (asciiJson), `src/modules/version.js` (1.0.10, SW_BUILD 18), `sw.js` (cache v54), Worker `src/worker.js` (asciiJson, UTF-8 headers and bodies)
- **Reason:** `JSON.stringify` writes non-ASCII characters as raw UTF-8 bytes. When such a body is passed on as a string it can be read as Latin-1, which turned the project arrow into three characters and pushed the message past the 200 character limit.
- **Risk:** none for ASCII text. Escaping only adds backslashes that the receiver turns back into the original characters.
- **Test steps:** sync a todo in a project -> the stored text holds a single arrow character and the message stays within 200 characters; a long title is shortened but keeps the due time.

