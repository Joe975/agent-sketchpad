import fs from 'node:fs';
import path from 'node:path';
import { spawnJsonl } from './proc.js';
import { summarizeTool } from './summarize.js';
import { CLAUDE_MODELS, buildCatalog } from './models.js';

export const APPROVAL_TOOL = 'mcp__sketchpad__approve';

/** Map one stream-json line from `claude -p --output-format stream-json` to normalized events. */
export function parseClaudeLine(obj) {
  if (obj.type === 'system' && obj.subtype === 'init') return [{ type: 'session', agentSessionId: obj.session_id }];
  if (obj.type === 'assistant') {
    const out = [];
    const u = obj.message?.usage;
    // Sub-agent turns have their own context; only the main conversation counts.
    if (u && !obj.parent_tool_use_id) {
      out.push({ type: 'usage', used: (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) });
    }
    for (const block of obj.message?.content ?? []) {
      if (block.type === 'text' && block.text?.trim()) out.push({ type: 'text', text: block.text });
      else if (block.type === 'tool_use') out.push({ type: 'tool', name: block.name, detail: summarizeTool(block.name, block.input) });
    }
    return out;
  }
  if (obj.type === 'result') {
    const out = [];
    const windows = Object.values(obj.modelUsage ?? {}).map((m) => m.contextWindow).filter(Number.isFinite);
    if (windows.length) out.push({ type: 'usage', used: null, window: Math.max(...windows) });
    for (const d of obj.permission_denials ?? []) {
      out.push({ type: 'denied', name: d.tool_name, detail: summarizeTool(d.tool_name, d.tool_input) });
    }
    out.push({ type: 'result', text: obj.result ?? '', isError: Boolean(obj.is_error), costUsd: obj.total_cost_usd });
    return out;
  }
  return [];
}

export function buildClaudeArgs({ resumeId, permissionMode, model, effort, addDirs = [], mcpConfigPath, name, systemPromptFile }) {
  const args = ['-p', '--output-format', 'stream-json', '--verbose'];
  if (name) args.push('--name', name); // shown in the `claude --resume` picker
  if (permissionMode) args.push('--permission-mode', permissionMode);
  if (model) args.push('--model', model);
  if (effort) args.push('--effort', effort);
  for (const d of addDirs) args.push('--add-dir', d);
  if (mcpConfigPath) args.push('--mcp-config', mcpConfigPath, '--permission-prompt-tool', APPROVAL_TOOL);
  // Claude reuses a resumed chat's first system prompt unless the snapshot is off.
  if (systemPromptFile) args.push('--append-system-prompt-file', systemPromptFile, '--system-prompt-snapshot', 'off');
  if (resumeId) args.push('--resume', resumeId);
  return args;
}

export function createClaudeAdapter(cfg) {
  return {
    id: 'claude',
    imageMode: 'path',
    catalog: async () => buildCatalog(cfg.models ?? CLAUDE_MODELS),
    start({ prompt, systemContext, cwd, addDirs, resumeId, approval, runDir, model, effort, title, onEvent }) {
      let mcpConfigPath = null;
      if (approval) {
        mcpConfigPath = path.join(runDir, 'mcp.json');
        const config = {
          mcpServers: {
            sketchpad: {
              command: process.execPath,
              args: [approval.mcpScript],
              env: { SKETCHPAD_APPROVAL_URL: approval.url, SKETCHPAD_APPROVAL_SECRET: approval.secret },
            },
          },
        };
        fs.writeFileSync(mcpConfigPath, JSON.stringify(config));
      }
      let systemPromptFile = null;
      if (systemContext) {
        // A file, not argv, so long context avoids Windows command-line quoting.
        systemPromptFile = path.join(runDir, 'system-context.md');
        fs.writeFileSync(systemPromptFile, systemContext);
      }
      const args = buildClaudeArgs({ resumeId, permissionMode: cfg.permissionMode, model: model || cfg.model, effort: effort || cfg.effort, addDirs, mcpConfigPath, name: title ? `Sketchpad: ${title}` : null, systemPromptFile });
      return spawnJsonl({ command: cfg.command || 'claude', args, cwd, stdinText: prompt, parse: parseClaudeLine, onEvent });
    },
  };
}
