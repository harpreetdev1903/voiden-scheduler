# Voiden Scheduler

Voiden plugin that runs `.void` files on a schedule using the system's scheduler (launchd on macOS, Task Scheduler on Windows, systemd user timers on Linux), and shows each run's result in Voiden. Runs keep going with Voiden closed. See [docs/design.md](docs/design.md).

Needs Node.js 20 or later (the first schedule installs a pinned `@voiden/runner`).

```bash
npm test        # unit tests + bundle checks
npm run zip     # dist/ → voiden-scheduler.zip, install from Voiden's plugin screen
```
