# Status

## Done

- Main chat, helper chats and scheduled tasks. Claude only for the main chat; the daily plan is off until `mainChat.planTime` is set.
- Codex runs over `codex app-server`, so sandbox exits, Git writes and screen control are asked on the tablet.
- Video review, GLB models with animation, a camera button, and attachments up to 2 GB.
- Replies is a full-width sheet that can be docked at a side on wide screens.
- More than one enrolled device in certificate mode (`tabletTls.devices`), with `--phone` in the enrollment script.
- Malformed cookies, malformed WebSocket frames and connections that break while being refused no longer stop the server. Before this, one request from an unpaired device could stop it in PIN mode.
- 223 server and 31 browser tests pass on Windows. Short real Claude Code and Codex runs also work. Not tried on a real tablet.
- Optional portable leases and Claim PC. See docs/LEASES.md for configuration, CLI, MCP and agent instructions. Tested on Windows with 117 server and 15 browser tests.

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
- Review should-fix items, all done:
  - `scratch` lives outside the repo (`scratchDir`, default `%LOCALAPPDATA%\agent-sketchpad\scratch`).
  - Plain HTTP mode sends the CSP and security headers, refuses WebSocket upgrades from other origins, and the thread no longer loads remote images.
  - The server no longer prints a pairing link with the device token.
  - OpenSSL is found through `git --exec-path` (`server/openssl.js`), or `SKETCHPAD_OPENSSL`.
  - `keep-running.ps1` reads the port from the config and creates `data/`; SETUP starts the server in its own window and checks for firewall Block rules. `restart-when-idle.ps1` removed.
  - Check-in watches scan files in 1 MiB chunks, up to 16 MiB.
  - **Update** on the usage readout only shows with a `refreshCommand`; **Always allow** only in certificate mode, outside `scratch`.
  - The example model's `source` points at its generator; repos with the same name in two roots get distinct ids.
  - Dates use the browser's or system locale; `machineName: null` falls back to "This PC"; `check:private` scans binaries and commit messages.
- Fixes from an open-ended review, merged 2026-12-31. Each fault was confirmed first; see the commit messages for detail.
  - One request with a malformed cookie, from a device that was never paired, stopped the server and its agents. So did a bad WebSocket frame or a brief file lock at the wrong moment.
  - Opening a chat while the PC restarted could erase its saved drawing.
  - Approvals show the whole request and wait the full ten minutes; the helper used to refuse after five.
  - An agent CLI that is a plain batch file starts from any folder, and a chat title can't run as a command.
  - Startup names bad config, a busy port, a missing web build, and folders or CLIs it can't find.
  - Unsent text survives a reload. The app recovers from a deleted chat or a restarting server.
  - A locked chat file or task list no longer stops the server from a scheduled-task or main-chat timer.
  - A device pairs only by PIN or certificate; `/pair?token=` is gone.

## Removed from the private build

- Web apps manager and original lease backend. Both depended on a private workspace registry.
- Servo and ribbon motion preview for one specific mechanism, and its example models.

## Next

- [ ] The review also reworked how messages, timers and the main page are built, without changing what they do. That work predates the main chat, helpers and scheduled tasks, so it needs redoing on top of them.
- [ ] Run `SETUP.md` on a clean Windows machine or VM with only one agent CLI installed.
- [ ] Add a CI workflow that runs `npm test` and the generic `check:private` rules.
- [ ] Cross-platform server (macOS, Linux): screenshots, process trees and the PowerShell helpers are Windows-only.
- [ ] GPU readings without an external monitor (for example `nvidia-smi`).
