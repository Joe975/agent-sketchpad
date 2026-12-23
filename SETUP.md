# Setting up Sketchpad

This guide is written for a coding agent (Claude Code, Codex or similar) setting Sketchpad up for the person in front of it. A person can follow it too.

**Agent: work through the steps in order.** Ask the person when a step says to. Don't guess their answers. Run commands yourself and report what you find. Never commit `sketchpad.config.json` or anything in `data/`. Ask before changing system settings (firewall rules, scheduled tasks).

## 1. Check the machine

Run these in PowerShell from the repo folder and note the results:

```powershell
[Environment]::OSVersion.VersionString   # Windows 10 or 11
node --version                           # v22 or later
git --version                            # Git for Windows (it also provides OpenSSL for certificate mode)
corepack --version                       # missing on Node 25 and later: npm install -g corepack
claude --version                         # Claude Code, if installed
codex --version                          # Codex, if installed
agy --version                            # Antigravity CLI, if installed
```

If Node is older than 22 or missing, stop and ask the person to install the current LTS from nodejs.org. If `corepack` is missing (Node 25 and later don't include it), run `npm install -g corepack`. Sketchpad needs at least one agent CLI. If none is installed, tell the person which ones Sketchpad supports and stop.

## 2. Ask about subscriptions and preferences

Ask these together, in one message:

1. **Name.** What should prompts call them? It appears as "Sam sent this from their tablet". They can leave it blank for "The user".
2. **Agents.** Which installed CLIs should Sketchpad offer? Each CLI uses its own sign-in and subscription (Claude Pro or Max for Claude Code, a ChatGPT plan for Codex, a Google account for Antigravity). Sketchpad never handles API keys.
3. **Project folders.** Which folders hold their git repos? Every git repo directly inside a listed folder becomes a project. Any other single folders to add?
4. **Tablet.** Will they use plain HTTP with a PIN (quick), or certificate mode (needed for the Projects view, takes about ten minutes)?
5. **Optional extras.** Do they want Sketchpad to start at logon? With Claude Code on, do they want the main chat to write a plan every day, and at what time? It uses some quota each time and is off by default (`mainChat.planTime`). Do they have a subscription usage collector to show in the header (see `docs/INTEGRATIONS.md`)?

Check that each chosen CLI is signed in to the subscription they expect:

- **Claude Code.** If `ANTHROPIC_API_KEY` is set in the environment, Claude Code bills that API key instead of the subscription. Tell them if it is set. Don't unset it without asking.
- **Codex.** `codex login status` shows the sign-in.
- **Antigravity.** Running `agy` once interactively signs in.

## 3. Write the config

Create `sketchpad.config.json` in the repo root. Start from `sketchpad.config.example.json` and keep only what differs from the defaults in `server/config.js`. Use forward slashes in paths. For example:

```json
{
  "userName": "Sam",
  "projectRoots": ["C:/Users/sam/source/repos"],
  "agents": {
    "claude": { "enabled": true },
    "codex": { "enabled": false },
    "antigravity": { "enabled": true }
  }
}
```

- Turn off agents they don't use. Claude and Codex are on by default; Antigravity is off.
- Tell them what each agent may do without asking. Claude follows their own Claude Code settings. Codex can write in the project folder and asks before leaving it. Antigravity runs in `auto` mode, where edits and safe commands go ahead; set `agents.antigravity.mode` to `default` if they want to be asked before every command and edit.
- If a CLI isn't on PATH for a background process, set `agents.<id>.command` to its full path from `where.exe claude`. Use the `.exe` or `.cmd` it lists, never a `.ps1`.
- Check every folder in `projectRoots` and `extraProjects` exists.

## 4. Install, build and test

```powershell
$env:COREPACK_ENABLE_DOWNLOAD_PROMPT = "0"   # otherwise corepack stops to ask before fetching pnpm
corepack pnpm install
npm run build
npm test
```

`npm test` must pass before you go on. For the browser tests, Playwright needs Chromium once:

```powershell
corepack pnpm exec playwright install chromium
npm run test:e2e
```

If a test fails, report the failing test name and output to the person. Don't change tests to make them pass.

If `npm run build` says `'pnpm' is not recognized`, the installed packages are out of date (for example after a `git pull`). Run `corepack pnpm install` again, then retry.

## 5. Let the tablet reach the PC

The tablet connects over the local network on port 8830, or whatever `port` you set. Windows Firewall usually blocks this. Ask the person before adding a rule. The command needs an elevated PowerShell:

```powershell
New-NetFirewallRule -DisplayName "Sketchpad" -Direction Inbound -Protocol TCP -LocalPort 8830 -Profile Private -Action Allow
```

Their Wi-Fi network must be set to **Private** in Windows for that rule to apply.

If someone once dismissed Windows' "allow access" prompt for Node.js, Windows added Block rules for `node.exe`, and those override the Allow rule. Check, and ask before removing any:

```powershell
Get-NetFirewallRule -Direction Inbound -Action Block -Enabled True | Where-Object { ($_ | Get-NetFirewallApplicationFilter).Program -like '*node.exe' }
```

## 6. Start and pair

Start the server in its own window so it keeps running while you carry on. Don't run `npm start` in your own shell; it never returns.

```powershell
Start-Process powershell -ArgumentList '-NoExit', '-Command', 'npm start' -WorkingDirectory (Get-Location).Path
```

The server prints its LAN addresses and a PIN in that window. Fix anything it lists as a **Warning** first: a web app that isn't built, or a project folder or agent CLI it can't find. If you can't see it, run `npm run pin` for a new PIN and `ipconfig` for the address. Give the person the address that starts with their home network prefix (often `192.168.`) and the PIN. On the tablet they open the address in Chrome and enter the PIN.

For certificate mode, follow `docs/TABLET_ENROLLMENT.md` now instead.

## 7. Check it works

1. In Chrome on the PC, open `http://localhost:8830`. It pairs automatically.
2. Ask the person to draw something on the tablet, pick the `scratch` project and an agent, and tap Send. They should see the agent's steps stream in, then a reply.
3. Optionally run a scripted live check. It uses a little quota, so ask first: `node e2e/live-agent.mjs claude haiku` or `node e2e/live-agent.mjs codex`.

## 8. Optional: start at logon

Ask first. `scripts/keep-running.ps1` restarts the server whenever nothing is listening on its port. To run it at logon:

```powershell
$repo = (Get-Location).Path
$action = New-ScheduledTaskAction -Execute "powershell.exe" -Argument "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$repo\scripts\keep-running.ps1`""
Register-ScheduledTask -TaskName "Sketchpad" -Action $action -Trigger (New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME)
```

It reads `port` from `sketchpad.config.json`. Server output goes to `data/server.log` and `data/server.err.log`; errors from earlier runs are kept in `data/server.err.old.log`. Stop the server window from step 6 first, or the logon copy finds the port taken and waits.

## 9. Finish

Tell the person:

- the address to bookmark on the tablet,
- which agents are enabled,
- which project folders are listed,
- anything you skipped or that failed.

Remind them that a paired tablet can make agents work in any listed repo. Keep the server on a trusted network.

## Optional shared resources

If the user wants agents to coordinate jobs, follow [the lease setup guide](docs/LEASES.md). Ask which jobs Claim PC may interrupt before enabling it.
