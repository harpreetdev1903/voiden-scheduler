# Scheduler plugin — design

Date: 2026-12-24 (v3, replaces the GitHub Actions design) · Status: built, macOS only

## Intent

Let a Voiden user run a `.void` file on a timer ("hit this API every Monday at 09:00",
"run my test file every night") and see every schedule, its runs and each run's result
without leaving Voiden.

v2 ran schedules on GitHub Actions. It was dropped because GitHub's machines can't reach
`localhost` or private networks (where most API testing starts), runs cost Actions minutes,
results arrived minutes late through polling, and setup needed a GitHub account, repo and app.
v3 runs on the user's own Mac, using the operating system's scheduler.

## What the user gets

- **Runs with Voiden open or closed** while the Mac is awake. Locking the screen doesn't stop
  runs. A run due while the Mac sleeps happens once when it wakes (launchd merges missed runs
  into one). Nothing runs while the Mac is shut down or the user is logged out.
- **Files run in place** from the project, with the environment that was active in Voiden when
  the schedule was saved. Editing the `.void` file changes the next run; no re-upload.
- **Live run history.** "Run now" shows "Running…" at once, and runs started while Voiden was
  closed appear when it opens.

## Non-goals (for now)

- Windows (Task Scheduler) and Linux (systemd timers). The tab says "macOS only for now".
- Waking the Mac to run (needs `pmset` with admin rights).
- Running while logged out (needs a system-wide LaunchDaemon and admin rights).
- Notifications, and recording runs that were skipped while the Mac was off.

## How it works

```
Voiden (main-process plugin)                       launchd (per user)
  schedules.json  ──writes──▶  ~/Library/LaunchAgents/app.voiden.scheduler.<slug>.plist
                                         │ at each StartCalendarInterval, or `launchctl kickstart`
                                         ▼
                              node bin/run-job.cjs <runDir> node runner/…/index.js run <file> …
                                         │ cwd = project folder
                                         ▼
  fs.watch(runs/) ◀──writes── runs/<slug>/<runId>.json   ("running", then the result)
       │
       └─▶ ipc runs:changed ─▶ Scheduler tab reloads
```

Everything lives in `<userData>/voiden-scheduler/`:

| Path | What |
|---|---|
| `schedules.json` | Source of truth: every schedule, including paused ones |
| `bin/run-job.cjs` | The launcher. Embedded in the main bundle and written on load, so launchd has a path that survives app updates |
| `runner/` | `@voiden/runner`, pinned (`RUNNER_VERSION` in `src/main/setup.ts`), installed with the user's npm on first save |
| `runs/<slug>/<runId>.json` | One file per run, newest 200 kept |
| `logs/<slug>.log` | launchd's stdout/stderr for the launcher, for when it can't start at all |

### Schedule → LaunchAgent

- **Times** are cron expressions in local time. launchd also uses local time, so there's no
  UTC conversion and daylight-saving changes need no handling. `calendarIntervals()` expands
  cron into `StartCalendarInterval` entries (lists, ranges and steps; at most 500). launchd
  can't OR day-of-month with weekday as cron does, so a schedule must use one or the other.
- **Program:** Node and `PATH` come from the user's interactive login shell (`$SHELL -ilc`),
  because apps opened from the Dock get a bare PATH and nvm/fnm/volta live in rc files. Node
  20+ is required. The plist sets `PATH` so runner scripts find the user's tools.
- **Environment:** from Voiden's `env:load` (renderer) at save time. A YAML environment becomes
  `--profile <p> --environment <env>`, a legacy `.env` file becomes `--env <path>`, and no
  environment passes neither. The runner reads the values from the project's `.voiden/` files
  on each run, so no secret is ever copied. Flags always include `--no-session --fail-on-error`.
- **One run at a time:** launchd never starts a job that's already running.
- **Pause** removes the LaunchAgent; **Resume** writes it again. **Delete** also removes the
  schedule's runs and log.
- **Names are checked before any file is touched.** Every action takes a slug that must match
  `^[a-z0-9]+(-[a-z0-9]+)*$` and belong to a stored schedule; anything else is refused. (Delete
  removes a folder recursively, so a path-like name must never reach it.)
- **Editing keeps the saved environment.** Switching to the active one is an explicit checkbox,
  shown only when they differ. If launchd refuses an edited job, the previous plist is put back
  and reloaded, so a live schedule never ends up stopped.
- **On load**, `reconcile()` rewrites any LaunchAgent whose plist no longer matches (for
  example Node moved or the plugin changed the args) and removes `app.voiden.scheduler.*`
  agents that have no schedule. Other agents are never touched.

### The launcher (`src/main/runjob.ts`)

Plain Node, no Electron. Writes the run as `running`, runs the command with
`--output-json`, then rewrites it as `done` with `conclusion` (`success` only if the runner
exited 0 and no request failed), the report, and `error` when there's no report (the last
4 KB of output, "could not start", or "stopped after 15 minutes"). Files are written to a
`.tmp` name and then renamed, so Voiden never reads half a file. The UI shows a `running`
record older than 20 minutes as "Interrupted" (the Mac shut down mid-run).

### IPC (`ext:voiden-scheduler:<name>`)

| Channel | Does |
|---|---|
| `setup:status` | `{ supported }`, true on macOS |
| `schedules:list` | Schedules plus `projectOpen` / `projectMissing` |
| `schedules:inspect` | Files the run uses and whether each variable has a value (never the value) |
| `schedules:save` | Validate, install the LaunchAgent, store. First save installs the runner |
| `schedules:delete` / `pause` / `resume` / `runNow` | As named |
| `runs:list` | A schedule's runs, newest first |
| `runs:changed` (event) | A run file changed |

## Risks

- **Node required.** Users without Node 20+ get a clear message on save. Bundling a runner
  that runs on Voiden's own Electron (`ELECTRON_RUN_AS_NODE=1`) would remove this, but the
  plugin zip can only carry three files.
- **First save needs the network** to install the runner (about 10 seconds).
- **Moved or deleted project:** runs fail with the runner's error, and the tab warns that the
  project folder is missing.
- **Uninstalling the plugin:** each job's plist carries the plugin's installed file path
  (`VOIDEN_SCHEDULER_PLUGIN`). When a job starts and that file is gone, the launcher deletes the
  plist and boots the job out instead of running. So a job stops at its next due time after an
  uninstall (verified against real launchd). A plugin update re-creates the jobs on load.
- macOS 13 and later shows a "background item added" notice the first time, and lists the
  jobs under Login Items.
