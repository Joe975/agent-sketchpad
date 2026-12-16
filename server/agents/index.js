import { createClaudeAdapter } from './claude.js';
import { createCodexAdapter } from './codex.js';
import { createAntigravityAdapter } from './antigravity.js';
import { createEchoAdapter } from './echo.js';

const FACTORIES = { claude: createClaudeAdapter, codex: createCodexAdapter, antigravity: createAntigravityAdapter, echo: createEchoAdapter };

/** Enabled adapters from config: { id: { label, adapter } }. */
export function createAdapters(agentsConfig) {
  const out = {};
  for (const [id, cfg] of Object.entries(agentsConfig)) {
    if (!cfg?.enabled || !FACTORIES[id]) continue;
    out[id] = { label: cfg.label ?? id, adapter: FACTORIES[id](cfg) };
  }
  return out;
}
