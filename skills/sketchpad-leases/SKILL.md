---
name: sketchpad-leases
description: Coordinate jobs on a shared PC using Sketchpad leases before starting work on a configured resource.
---

Use the configured sketchpad-leases MCP tools or the absolute path to the installation's scripts/leases.mjs as CLI below.

1. Call status or run `node CLI status`. Match the job to an existing resource. Ask if the mapping is unclear. Never claim the PC on behalf of an agent.
2. For a foreground executable prefer `node CLI run RESOURCE OWNER "task" --wait 120 EXE ARG...`. Use a unique owner per task. The wrapper handles renewal and release.
3. Otherwise call acquire with resource, owner and task or run `node CLI acquire RESOURCE OWNER "task" --wait 120`. If busy, wait and retry. Start only after receiving a token. Keep it private.
4. Call heartbeat with token or run `node CLI heartbeat TOKEN` at least once a minute. Leases expire after ten minutes. Stop work immediately on a failed heartbeat or stop=true. Use the wrapper for blocking work.
5. Always call release with token or run `node CLI release TOKEN` on completion or cancellation. After interruption, acquire again before restarting.
