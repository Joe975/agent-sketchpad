# Status

## Done

- First public version, split from a private single-user build.
- Generic config: `userName`, `machineName`, `projectRoots` (empty by default), optional `hardwareMonitorUrl` and `subscriptionUsage`.
- Built-in CPU and RAM sampler for the hardware widget; GPU needs an external monitor.
- Models is a plain STL viewer with pins, notes and captures. It has a generated phone-stand example in `scratch`.
- `SETUP.md` lets an agent install and configure Sketchpad for someone.
- `npm run check:private` scans for personal data, with personal patterns kept outside the repo.
- Pre-publication review (two independent reviewers, 2026-12-17). Blockers fixed:
  - Agent CLIs installed by npm (`.cmd` shims) now start: `server/agents/resolve-command.js` unwraps them to `node <script>` or the bundled exe.
  - Removed the unused `POST /api/pin`, which a DNS-rebinding page could have used to pair. PINs come only from `npm run pin`.
  - SETUP covers Node 25+ (no bundled corepack), the corepack download prompt and the pinned Playwright version.
- `npm test` (102) and `npm run test:e2e` (14) pass.

## Removed from the private build

- Web apps manager and workspace lease readout. Both depended on a private workspace registry.
- Servo and ribbon motion preview for one specific mechanism, and its example models.

## Next

Review findings not fixed yet, most important first:

- [ ] Scratch lives in `data/scratch` inside this repo, so scratch runs read this repo's AGENTS.md and `git` acts on this checkout. Move it outside the repo or `git init` it.
- [ ] Plain HTTP mode: send the CSP and security headers too, check `Origin` on `/ws` upgrades, and stop marked rendering remote images in `web/src/Thread.jsx`.
- [ ] `server/index.js` prints a pairing link with the permanent device token (and `keep-running.ps1` logs it). Remove it or make it single-use.
- [ ] OpenSSL lookup only tries `C:/Program Files/Git`; derive it from `git --exec-path` (tests and enrollment).
- [ ] `keep-running.ps1`: read `port` from the config and create `data/`. SETUP step 6 should start the server in the background, and check for Windows Firewall Block rules on node.exe.
- [ ] `check-in-watch.js` reads a whole watched file into memory; scan in chunks.
- [ ] Hide **Update** on the usage readout when no `refreshCommand` is set; Always allow points to a rules list that HTTP mode lacks.
- [ ] Example model `source` resolves to a missing folder; duplicate repo names across roots collide.
- [ ] Nits: `en-NZ` locale in `server/store.js` and `web/src/repeat-form.js`; `machineName: null` shows "null hardware"; "one-minute averages" text vs the built-in sampler; `restart-when-idle.ps1` is unused; `check:private` skips binaries and commit messages.

Later:

- [ ] Run `SETUP.md` on a clean Windows machine or VM with only one agent CLI installed.
- [ ] Add a CI workflow that runs `npm test` and the generic `check:private` rules.
- [ ] Cross-platform server (macOS, Linux): screenshots, process trees and the PowerShell helpers are Windows-only.
- [ ] GPU readings without an external monitor (for example `nvidia-smi`).
