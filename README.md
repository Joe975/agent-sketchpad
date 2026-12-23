# Agent Sketchpad

Sketch on a tablet, send the drawing to a coding agent on your PC, and watch it work. Sketchpad runs Claude Code, Codex or the Antigravity CLI headless in one of your git repos. It streams each step back to the tablet and asks you there before a risky tool call runs. It also has viewers for leaving notes on 3D models (STL and GLB) and videos, a main chat that keeps track of the others, and a Projects view for browsing repos, starting updates and scheduling tasks without drawing anything.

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

The Projects view needs certificate mode, which lets in only the devices you enroll, each with a client certificate, over HTTPS. See [docs/TABLET_ENROLLMENT.md](docs/TABLET_ENROLLMENT.md).

## Use it

- **Draw.** The pen is selected when a sketch opens. Excalidraw's toolbar has shapes, arrows, text and the eraser. **Undo** sits near the top of the canvas. Pinch with two fingers to zoom.
- **Pick where the work happens.** The two drop-downs set the project (a git repo under one of your project roots, or `scratch`) and the agent.
- **Send.** Add an instruction (or tap a quick phrase, or use the keyboard's mic), then Send. The sketch goes as a PNG.
- **Model and effort.** Default leaves the choice to the CLI. Claude and Codex list models with separate effort choices. Antigravity lists the combinations from `agy models`. Sketchpad remembers your last choice per agent.
- **Watch.** **Replies** shows the agent's steps live, then its answer and any images it saved. Drag its top edge to resize it. On a wide screen, drag the top handle to the left or right of the window to dock it there.
- **Follow up.** Type under the conversation and tap **Reply**. The agent keeps the same context. Use **Send** to attach a new sketch or model view. Text you haven't sent stays in the box if the page reloads.
- **Set a goal.** Tap **Goal** and describe when the work is done. Sketchpad sends it as the harness's own `/goal` command, so the agent keeps going until the goal is met.
- **Hand off a chat.** **Handoff** moves the conversation to another harness, model or effort, or starts a fresh session to drop a long context.
- **Resume after a usage limit.** Tap **Schedule continue** under the limit message. Sketchpad sends "Continue" after the reset, even if the tablet is closed.
- **Check-ins.** An agent can book a check-in from its outbox. Sketchpad sends its note back after a set time, or as soon as a watched process exits or a log file contains some text.
- **Approve.** If Claude hits something your permission settings won't auto-approve, or Codex wants to leave its sandbox or control an app on the PC's screen, a full-screen Allow/Deny prompt shows the whole request. Unanswered requests are denied after 10 minutes.
- **Iterate.** Tap Annotate on a returned image to draw on it and send it back.
- **Add a photo.** Tap the camera button, then **Take photo** or **Gallery**. In the top bar the photo goes on the canvas. Beside **Attach** it goes with your message, and **Gallery** offers videos too.
- **Attach files.** Up to eight per message, each under 2 GB, videos included. Files over 8 MB upload when you send; keep the page open until it finishes.
- **Capture the PC's screen.** The monitor button screenshots the PC's screens for annotation.
- **Review 3D parts.** Tap **Models** and open the **Phone stand** example. Drag to rotate, pinch to zoom and pan, or use **Fit**, **Top** and **Side**. Choose **Add pin**, tap a surface and write a note. Notes save in the project's `reviews/sketchpad/<model-id>.json`, in millimetres in the CAD frame.
- **Send model feedback.** **Send** in Models captures the view and includes the model paths and pins. **Sketch on view** copies the view to the canvas so you can draw arrows first.
- **Find more models.** Models lists STL files under the project's `models/`, `projects/*/models/` and `components/stl/` folders, plus any STL an agent returned in this session. It also lists GLB files anywhere in the project (newest 500, up to eight folders deep), skipping folders such as `node_modules`, `build`, `tmp` and `cache`. Files over 50 MB are skipped.
- **Review GLBs.** A GLB keeps its own materials and textures and is read as metres, Y up, front along -Z. An animated one gets **Play**, a clip picker and a time slider. A pin remembers the clip and time it was placed at.
- **Review videos.** Tap **Videos** and pick a clip from the project (MP4, MOV, M4V, WebM or MKV) or **Upload video** from the tablet. Play, step a frame either way, change the speed or scrub. Whether a file plays depends on the browser; MP4 (H.264) and WebM are safe.
- **Leave video notes.** Pause and choose **Add note**. Tap the picture to mark a spot, or move on and choose **End here** to cover a range. **Send** gives the agent the notes, a still for each and the video's path. Notes save in the project's `reviews/sketchpad/`. **Sketch on frame** copies the frame into the canvas.

The header shows CPU and RAM use in both modes. In certificate mode, **Projects** adds a project browser. Search repos and read their STATUS, TASKS and README files. See recent commits and Sketchpad chats, and flag the ones to keep on top. Start an update with an instruction and attachments, or set up a repeating instruction. Certificate mode can also show your agent subscription usage in the header ([docs/INTEGRATIONS.md](docs/INTEGRATIONS.md)).

## Main chat

Tap **Main** for one lasting chat above the projects. It keeps track of every other Sketchpad chat, whoever started it. It runs on Claude Code.

- **Get a plan.** Tap **Plan now** for what needs your answer, what finished and what is still going, with a few next steps. Set `mainChat.planTime` (for example `"07:00"`) to get one every day. Each plan uses some of your quota, so this is off by default.
- **Start a suggestion.** **What it will say** shows the exact instruction. Tap **Start** to run it.
- **Tell it what to do.** For example, "start a flight log in the drone project", "tell the shed chat yes" or "stop the render". It links to every chat it touches and tells you when one it started finishes.
- **See what is waiting.** **Working** and **To read** count your chats live, without using an agent.

Unasked, it can only suggest. The server refuses its start, reply, stop and mark-read tools in any turn you did not send. It can read files, but it can't change them, run commands or answer permission requests.

## Helpers

Ask any chat to split its work, for example "split this between Codex and Claude", and it starts each job as a chat of its own.

- **See them together.** The chat that started them shows **Helpers** above the conversation. Tap a helper to open it, or **Stop**.
- **Get the results.** When helpers finish, the chat that started them gets their results, checks the work and goes on with the plan you approved.
- **Same project.** A helper that changes files gets its own copy (a git worktree and branch) made from the last commit. The chat that started it merges the work. The copy has no ignored files, so `node_modules` and local settings are missing.

Five helpers can be active at once in each chat, and helpers can't start their own. If you stop the chat that started them, results wait until you next write there.

## Schedule a task

Needs certificate mode. On a project page, under **Give an instruction**, set **Run** to **Later, once** or **Recurring** and tap **Schedule**. An explorer looks through the project straight away without changing anything, then writes a plan and any questions. The run goes ahead at its time whether or not you answer; each question shows what it will assume.

Under **Scheduled** you can answer, edit the plan, **Run now**, change or cancel a task, and read the last result. Steps that can't be undone, such as publishing, are left for your OK unless your instruction asks for them. If the PC was asleep, a missed task runs once when it is back.

## How agents run

Each send starts a headless process in the chosen project folder:

| Agent | Command | Permissions |
|---|---|---|
| Claude Code | `claude -p --output-format stream-json --name "Sketchpad: <title>" --resume <id>` | Your own Claude Code settings decide. Anything that still needs a person is asked on the tablet through a small MCP server (`server/approval-mcp.js`, passed as `--permission-prompt-tool`). Set `agents.claude.permissionMode` to override. |
| Codex | `codex app-server` (goal turns: `codex exec --json`) | `workspace-write` sandbox: the project and the folders in `agents.codex.writableDirs`. Work inside it never asks. A command or edit that needs to leave it, including any Git write, is asked on the tablet. Goal turns can't ask, so there those fail. Set `agents.codex.appServer` to `false` to go back to `codex exec`, which refuses those requests. |
| Antigravity CLI | `agy acp` | Antigravity's `auto` mode plus your account's rules. Set `agents.antigravity.mode` to `default`, `accept-edits` or `plan` to change it. Approval requests appear on the tablet. |

In certificate mode, **Always allow** on the approval dialog saves a rule for that agent in that project: the exact command, file or address, or every use of the tool if the request names none of these. The dialog says which. For Codex the button is **Always allow Git commits**. It appears when a command only stages, commits or merges in the project's own repo. Pushes, amends, scripts Sketchpad can't fully read and repos with Git hooks still ask. Rules live in `data/approval-rules.json`; remove them under **Allowed without asking** on the project page. Plain HTTP mode and the `scratch` project only offer Allow and Deny.

**Screen control.** Codex can see and click in Windows apps through the ChatGPT desktop app, which must be open. In certificate mode the tablet asks once per app; Allow then covers that app in every project until you remove it. Plain HTTP mode asks again for each reply.

Claude runs are named `Sketchpad: <title>`, so `claude --resume` at the desk lists them.

The prompt gives the agent the sketch and an outbox folder. An image, STL, GLB or video it saves there appears under its reply. Each CLI uses your user-level settings, skills and MCP servers.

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
| `agents.codex.writableDirs` | Extra folders Codex may write to without asking. |
| `mainChat` | `enabled`, `planTime` (local `"HH:MM"` for a daily plan, `null` for none) and `agent`. |
| `helperWorktreeDir` | Where helpers' copies of a project go. Default `data/worktrees`. |
| `port`, `host` | Where the server listens. Default `0.0.0.0:8830`. |
| `tabletTls` | Certificate mode. See [docs/TABLET_ENROLLMENT.md](docs/TABLET_ENROLLMENT.md). |
| `hardwareMonitorUrl`, `subscriptionUsage` | Optional header readouts. See [docs/INTEGRATIONS.md](docs/INTEGRATIONS.md). |
| `approvalTimeoutSec` | How long an approval waits before it's denied. Default 600. |

For Antigravity, sign in once with `agy`, then set `agents.antigravity.enabled` to `true`. Older installs without `agy acp` can set `agents.antigravity.acp` to `false` for headless mode, which declines interactive permission requests.

## Data

Everything lives in `data/` (gitignored): `auth.json` (device token and current PIN), `main-chat.json` (the main chat's notes), `schedules.json`, `uploads/` (files on their way to a message) and `sessions/<id>/` with `session.json` (turns and step logs), `scene.json` (the canvas) and `files/` (every sketch sent and image returned). Delete `data/auth.json` to unpair every device.

## Security

- A paired device can make an agent work in any listed repo. Claude still needs your Allow for anything your settings don't auto-approve. Codex needs it to leave its sandbox, but in an app you have allowed it can do anything you could by clicking.
- Permission prompts are a check on agents working normally, not a wall against a hostile one. An agent with shell access runs as you.
- In plain HTTP mode every API call and the WebSocket need the device token. Other devices pair with a single-use PIN that expires after 10 minutes and burns after 5 wrong tries. Anyone who can see your Wi-Fi traffic could copy the cookie, so keep it on a trusted network.
- Certificate mode accepts only the client certificates you enroll, over HTTPS, and turns off PINs and cookies.
- For remote access use a VPN such as Tailscale, not port forwarding.

## Develop

```powershell
npm test               # server tests (node:test), no network, no real agents
npm run build
npm run test:e2e       # browser tests with the echo agent; screenshots in e2e/artifacts
node scripts/e2e-parallel.mjs          # the same browser tests in four parallel parts
npm run check:private  # scan tracked files for personal data before you push
node e2e/live-agent.mjs claude haiku   # real Claude run (uses a little quota)
node e2e/live-agent.mjs codex          # real Codex run
node e2e/live-main-chat.mjs sonnet     # real plan over a copy of your chats
cd web; corepack pnpm dev              # Vite dev server on :5173, proxies to :8830
```

Enable the echo agent (`"agents": {"echo": {"enabled": true}}`) to click through the UI without spending quota.

Layout: `server/` (Express and ws, agent adapters in `server/agents/`), `web/` (React and Excalidraw, built to `web/dist/`), `shared/`, `test/`, `e2e/`.

## License

MIT. See [LICENSE](LICENSE).
