import fs from 'node:fs';
import path from 'node:path';
import { spawnJsonl } from './proc.js';
import { summarizeTool } from './summarize.js';
import { HELPER_SERVER } from '../helper-tools.js';
import { CLAUDE_MODELS, buildCatalog } from './models.js';

export const APPROVAL_TOOL = 'mcp__sketchpad__approve';
// The main chat reads files and works through its own tools, so it cannot change anything itself.
const MAIN_CHAT_ARGS = ['--tools', 'Read,Grep,Glob', '--allowedTools', 'mcp__chats', '--strict-mcp-config'];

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

// Plan mode with nobody to ask: anything that would prompt is denied. The edit tools and the
// tool that asks to leave plan mode are removed, so the reply itself carries the plan.
const READ_ONLY_ARGS = ['--permission-mode', 'plan', '--permission-prompts', 'none',
  '--disallowedTools', 'Edit,Write,NotebookEdit,ExitPlanMode,AskUserQuestion'];

export function buildClaudeArgs({ resumeId, permissionMode, model, effort, addDirs = [], mcpConfigPath, name, systemPromptFile, mainChat = false, helpers = false, readOnly = false }) {
  const args = ['-p', '--output-format', 'stream-json', '--verbose'];
  if (name) args.push('--name', name); // shown in the `claude --resume` picker
  if (readOnly) args.push(...READ_ONLY_ARGS);
  else if (permissionMode) args.push('--permission-mode', permissionMode);
  if (model) args.push('--model', model);
  if (effort) args.push('--effort', effort);
  for (const d of addDirs) args.push('--add-dir', d);
  if (mcpConfigPath) args.push('--mcp-config', mcpConfigPath, '--permission-prompt-tool', APPROVAL_TOOL);
  if (mainChat) args.push(...MAIN_CHAT_ARGS);
  if (helpers) args.push('--allowedTools', `mcp__${HELPER_SERVER}`);
  // Claude reuses a resumed chat's first system prompt unless the snapshot is off.
  if (systemPromptFile) args.push('--append-system-prompt-file', systemPromptFile, '--system-prompt-snapshot', 'off');
  if (resumeId) args.push('--resume', resumeId);
  return args;
}

export function createClaudeAdapter(cfg) {
  return {
    id: 'claude',
    imageMode: 'path',
    mainChat: true,
    canLead: () => true,
    catalog: async () => buildCatalog(cfg.models ?? CLAUDE_MODELS),
    start({ prompt, systemContext, cwd, addDirs, resumeId, approval, mainChat, helpers, runDir, model, effort, title, readOnly, onEvent }) {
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
        if (mainChat) {
          config.mcpServers.chats = {
            command: process.execPath,
            args: [mainChat.mcpScript],
            env: { SKETCHPAD_CHATS_URL: mainChat.url, SKETCHPAD_CHATS_SECRET: approval.secret },
          };
        }
        if (helpers) {
          config.mcpServers[HELPER_SERVER] = {
            command: process.execPath,
            args: [helpers.mcpScript],
            env: { SKETCHPAD_CHATS_URL: helpers.url, SKETCHPAD_CHATS_SECRET: helpers.secret },
          };
        }
        fs.writeFileSync(mcpConfigPath, JSON.stringify(config));
      }
      let systemPromptFile = null;
      if (systemContext) {
        // A file, not argv, so long context avoids Windows command-line quoting.
        systemPromptFile = path.join(runDir, 'system-context.md');
        fs.writeFileSync(systemPromptFile, systemContext);
      }
      const args = buildClaudeArgs({ resumeId, permissionMode: cfg.permissionMode, model: model || cfg.model, effort: effort || cfg.effort, addDirs, mcpConfigPath, name: title ? `Sketchpad: ${title}` : null, systemPromptFile, mainChat: Boolean(mainChat), helpers: Boolean(helpers), readOnly });
      return spawnJsonl({ command: cfg.command || 'claude', args, cwd, stdinText: prompt, parse: parseClaudeLine, onEvent });
    },
  };
}
