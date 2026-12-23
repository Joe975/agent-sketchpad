# Share a PC with agents

Ask your agent to configure Sketchpad leases for the resources you share. Each name gives one job exclusive access. Pick names together and decide which jobs can safely lose unfinished work.

## Set up once

Use Node 22.13+ with built-in SQLite. In sketchpad.config.json replace the null leases setting with a map like this one.

```json
"leases": {
  "gpu:0": true,
  "cpu:heavy": true,
  "ram:large": true,
  "checkout:demo": false
}
```

True lets Claim PC interrupt a job. False protects it. CPU and memory names are reservations, with no measured limits. Changes apply to new reservations. Drain existing jobs before changing the configuration. Use the same installation and local data directory for all clients. Keep dataDir absolute if you override it.

Restart Sketchpad in [certificate mode](../SETUP.md) for tablet controls. Tap **Leases**, then **Claim PC**. Check the affected jobs, select a duration and confirm. Extend timed claims by an hour or release early. An indefinite claim persists across restarts. Releasing lets agents acquire again. It does not restart interrupted jobs.

## Connect each agent

Give the agent [these instructions](../skills/sketchpad-leases/SKILL.md) and the absolute path to scripts/leases.mjs. No extra service or network port is needed. Use the CLI or register this stdio MCP server in your client's configuration, adjusting the path.

```json
{
  "mcpServers": {
    "sketchpad-leases": {
      "command": "node",
      "args": ["C:/Tools/agent-sketchpad/scripts/leases.mjs", "mcp"]
    }
  }
}
```

MCP exposes status, acquire, heartbeat and release. No agent tool claims the PC. Run the following in PowerShell to try a managed job. It waits up to 30 seconds for the GPU, then runs a harmless 60-second timer. During that minute try claiming the PC from the tablet.

```powershell
$cli = 'C:/Tools/agent-sketchpad/scripts/leases.mjs'
node $cli status
node $cli run gpu:0 demo "Lease check" --wait 30 node -e "setTimeout(() => {}, 60000)"
```

Use a foreground executable. The wrapper renews every two seconds and attempts to stop its Windows process tree on revocation or renewal failure. Detached jobs or a crashed wrapper can leave work running. A revoked lease confirms loss of permission, not process exit. Only use this with trusted local agents. Anyone with write access to the database can change it.

Waiting retries once per second without priority ordering. Cancel with Ctrl+C. A busy CLI exits with code 2. The database is data/leases.sqlite by default. Set leases back to null and restart to disable after releasing claims and draining jobs.
