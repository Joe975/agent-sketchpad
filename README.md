# Agent Sketchpad

Sketch on a tablet, send the drawing to a coding agent on your PC, and watch it work. Sketchpad runs Claude Code, Codex or the Antigravity CLI headless in one of your git repos. It streams each step back to the tablet and asks you there before a risky tool call runs. It also has a 3D viewer for leaving pinned notes on STL parts, and a Projects view for browsing repos and starting updates without drawing anything.

Windows only for now. The server runs on your PC; the tablet only needs Chrome.

## Set it up

The quickest way is to ask an agent. Open Claude Code or Codex in this folder and say:

> Set up Sketchpad for me by following SETUP.md.

It checks what's installed and asks which agents you use and where your projects live. Then it writes `sketchpad.config.json`, builds the app, runs the tests and helps you pair your tablet. People can follow [SETUP.md](SETUP.md) by hand too.

You need Windows 10 or 11, Node.js 22 or later, Git for Windows, and at least one signed-in agent CLI: [Claude Code](https://docs.anthropic.com/en/docs/claude-code), [Codex](https://github.com/openai/codex) or Antigravity (`agy`).

## Share resources with agents

[Set up leases and Claim PC](docs/LEASES.md) to coordinate jobs across agents and take the PC back from your tablet. Optional, off by default.

## Start it

```powershell
npm start
```

The server prints its addresses. In plain HTTP mode it also prints a pairing PIN:

```
Sketchpad listening on port 8830
  http://MY-PC:8830
  http://192.168.1.x:8830
Pair a tablet: open one of the addresses above and enter PIN 123456 (valid 10 minutes).
```

On the tablet, open one of those addresses in Chrome and enter the PIN. The tablet stays paired for a year. Run `npm run pin` for a new PIN. A browser on the PC itself pairs automatically.

Tip: Chrome menu > Add to Home screen, then the Full screen button in the sketches drawer, gives an app-like window with no address bar.

The Projects view needs certificate mode, which pins one tablet with a client certificate over HTTPS. See [docs/TABLET_ENROLLMENT.md](docs/TABLET_ENROLLMENT.md).

## Use it

- **Draw.** The pen is selected when a sketch opens. Excalidraw's toolbar has shapes, arrows, text and the eraser. **Undo** sits near the top of the canvas. Pinch with two fingers to zoom.
- **Pick where the work happens.** The two drop-downs set the project (a git repo under one of your project roots, or `scratch`) and the agent.
- **Send.** Add an instruction (or tap a quick phrase, or use the keyboard's mic), then Send. The sketch goes as a PNG.
- **Model and effort.** Default leaves the choice to the CLI. Claude and Codex list models with separate effort choices. Antigravity lists the combinations from `agy models`. Sketchpad remembers your last choice per agent.
- **Watch.** The reply panel shows the agent's steps live, then its answer and any images it saved.
- **Follow up.** Type under the conversation and tap **Reply**. The agent keeps the same context. Use **Send** to attach a new sketch or model view.
- **Set a goal.** Tap **Goal** and describe when the work is done. Sketchpad sends it as the harness's own `/goal` command, so the agent keeps going until the goal is met.
- **Hand off a chat.** **Handoff** moves the conversation to another harness, model or effort, or starts a fresh session to drop a long context.
- **Resume after a usage limit.** Tap **Schedule continue** under the limit message. Sketchpad sends "Continue" after the reset, even if the tablet is closed.
- **Check-ins.** An agent can book a check-in from its outbox. Sketchpad sends its note back after a set time, or as soon as a watched process exits or a log file contains some text.
- **Approve.** If Claude hits something your permission settings won't auto-approve, a full-screen Allow/Deny prompt appears. Unanswered requests are denied after 10 minutes.
- **Iterate.** Tap Annotate on a returned image to draw on it and send it back.
- **Bring in images.** The picture button imports a photo from the tablet. The monitor button screenshots the PC's screens for annotation.
- **Review 3D parts.** Tap **Models** and open the **Phone stand** example. Drag to rotate, pinch to zoom and pan, or use **Fit**, **Top** and **Side**. Choose **Add pin**, tap a surface and write a note. Notes save in the project's `reviews/sketchpad/<model-id>.json`, in millimetres in the CAD frame.
- **Send model feedback.** **Send** in Models captures the view and includes the model paths and pins. **Sketch on view** copies the view to the canvas so you can draw arrows first.
- **Find more models.** Models lists STL files under the project's `models/`, `projects/*/models/` and `components/stl/` folders, plus any STL an agent returned in this session. Files over 50 MB are skipped.

The header shows CPU and RAM use in both modes. In certificate mode, **Projects** adds a project browser. Search repos and read their STATUS, TASKS and README files. See recent commits and Sketchpad chats, and flag the ones to keep on top. Start an update with an instruction and attachments, or set up a repeating instruction. Certificate mode can also show your agent subscription usage in the header ([docs/INTEGRATIONS.md](docs/INTEGRATIONS.md)).

## How agents run

Each send starts a headless process in the chosen project folder:

| Agent | Command | Permissions |
|---|---|---|
| Claude Code | `claude -p --output-format stream-json --name "Sketchpad: <title>" --resume <id>` | Your own Claude Code settings decide. Anything that still needs a person is asked on the tablet through a small MCP server (`server/approval-mcp.js`, passed as `--permission-prompt-tool`). Set `agents.claude.permissionMode` to override. |
| Codex | `codex exec --json -i sketch.png` (`exec resume <id>` for follow-ups) | `workspace-write` sandbox. Codex in exec mode never asks; commands outside the sandbox fail. |
| Antigravity CLI | `agy acp` | Antigravity's `auto` mode plus your account's rules. Set `agents.antigravity.mode` to `default`, `accept-edits` or `plan` to change it. Approval requests appear on the tablet. |

In certificate mode, **Always allow** on the approval dialog saves a rule for that agent in that project: the exact command, file or address. Rules live in `data/approval-rules.json`; remove them on the project page. Plain HTTP mode and the `scratch` project only offer Allow and Deny.

Claude runs are named `Sketchpad: <title>`, so `claude --resume` at the desk lists them.

The prompt gives the agent the sketch and an outbox folder. A PNG, JPG or STL it saves there appears under its reply. Each CLI uses your user-level settings, skills and MCP servers.

## Configure

`sketchpad.config.json` (gitignored) overrides the defaults in `server/config.js`. Start from `sketchpad.config.example.json`.

| Setting | What it does |
|---|---|
| `userName` | How prompts refer to you ("Sam sent this from their tablet"). Default "The user". |
| `machineName` | Label on the hardware widget. Default: the PC's hostname. |
| `projectRoots` | Folders whose git repos appear as projects. Two repos with the same folder name get the parent folder added to the second one's name. |
| `extraProjects` | `[{ "name", "dir" }]` for folders outside those roots. |
| `scratchDir` | Folder for the `scratch` project. Default `%LOCALAPPDATA%\agent-sketchpad\scratch`, kept outside this repo so scratch runs don't pick up its AGENTS.md or git history. |
| `agents.<id>.enabled` | Turn `claude`, `codex`, `antigravity` or the test agent `echo` on or off. |
| `agents.<id>.command` | Executable path if the CLI isn't on the server's PATH. |
| `agents.<id>.model`, `effort`, `models` | What Default means, and the picker list (`[{"id", "label", "efforts": [...]}]`). |
| `port`, `host` | Where the server listens. Default `0.0.0.0:8830`. |
| `tabletTls` | Certificate mode. See [docs/TABLET_ENROLLMENT.md](docs/TABLET_ENROLLMENT.md). |
| `hardwareMonitorUrl`, `subscriptionUsage` | Optional header readouts. See [docs/INTEGRATIONS.md](docs/INTEGRATIONS.md). |
| `approvalTimeoutSec` | How long an approval waits before it's denied. Default 600. |

For Antigravity, sign in once with `agy`, then set `agents.antigravity.enabled` to `true`. Older installs without `agy acp` can set `agents.antigravity.acp` to `false` for headless mode, which declines interactive permission requests.

## Data

Everything lives in `data/` (gitignored): `auth.json` (device token and current PIN) and `sessions/<id>/` with `session.json` (turns and step logs), `scene.json` (the canvas) and `files/` (every sketch sent and image returned). Delete `data/auth.json` to unpair every device.

## Security

- A paired device can make an agent work in any listed repo. Claude still needs your Allow for anything your settings don't auto-approve. Codex is limited by its sandbox.
- In plain HTTP mode every API call and the WebSocket need the device token. Other devices pair with a single-use PIN that expires after 10 minutes and burns after 5 wrong tries. Anyone who can see your Wi-Fi traffic could copy the cookie, so keep it on a trusted network.
- Certificate mode pins one tablet's client certificate over HTTPS and turns off PINs and cookies.
- For remote access use a VPN such as Tailscale, not port forwarding.

## Develop

```powershell
npm test               # server tests (node:test), no network, no real agents
npm run build
npm run test:e2e       # browser tests with the echo agent; screenshots in e2e/artifacts
npm run check:private  # scan tracked files for personal data before you push
node e2e/live-agent.mjs claude haiku   # real Claude run (uses a little quota)
node e2e/live-agent.mjs codex          # real Codex run
cd web; corepack pnpm dev              # Vite dev server on :5173, proxies to :8830
```

Enable the echo agent (`"agents": {"echo": {"enabled": true}}`) to click through the UI without spending quota.

Layout: `server/` (Express and ws, agent adapters in `server/agents/`), `web/` (React and Excalidraw, built to `web/dist/`), `shared/`, `test/`, `e2e/`.

## License

MIT. See [LICENSE](LICENSE).
