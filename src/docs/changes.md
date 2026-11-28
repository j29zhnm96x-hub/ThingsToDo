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

