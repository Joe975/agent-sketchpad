import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseClaudeLine, buildClaudeArgs, APPROVAL_TOOL } from '../server/agents/claude.js';
import { parseCodexLine, buildCodexArgs, codexMessage } from '../server/agents/codex.js';
import { parseAntigravityLine, buildAntigravityArgs, parseAntigravityModels } from '../server/agents/antigravity.js';
import { createAdapters } from '../server/agents/index.js';
import { buildPrompt, goalCommand } from '../server/agents/prompt.js';
import { parseCodexModels, buildCatalog, checkChoice, createCatalog } from '../server/agents/models.js';

// Shapes taken from real `claude -p --output-format stream-json --verbose` and `codex exec --json` runs.
test('claude stream-json maps to normalized events', () => {
  assert.deepEqual(parseClaudeLine({ type: 'system', subtype: 'init', session_id: 'abc' }), [{ type: 'session', agentSessionId: 'abc' }]);
  assert.deepEqual(
    parseClaudeLine({
      type: 'assistant',
      message: {
        content: [
          { type: 'text', text: 'Looking at the sketch' },
          { type: 'tool_use', name: 'Read', input: { file_path: 'C:/x/sketch.png' } },
          { type: 'thinking', thinking: 'hidden' },
        ],
      },
    }),
    [
      { type: 'text', text: 'Looking at the sketch' },
      { type: 'tool', name: 'Read', detail: 'C:/x/sketch.png' },
    ],
  );
  assert.deepEqual(
    parseClaudeLine({
      type: 'result',
      result: 'pong',
      is_error: false,
      total_cost_usd: 0.01,
      permission_denials: [{ tool_name: 'Bash', tool_input: { command: 'rm -rf build' } }],
    }),
    [
      { type: 'denied', name: 'Bash', detail: 'rm -rf build' },
      { type: 'result', text: 'pong', isError: false, costUsd: 0.01 },
    ],
  );
  assert.deepEqual(parseClaudeLine({ type: 'rate_limit_event' }), []);
});

test('claude args wire the approval tool and resume', () => {
  const args = buildClaudeArgs({ resumeId: 'r1', permissionMode: 'acceptEdits', addDirs: ['D:/s'], mcpConfigPath: 'm.json' });
  assert.deepEqual(args.slice(0, 4), ['-p', '--output-format', 'stream-json', '--verbose']);
  assert.ok(args.join(' ').includes(`--mcp-config m.json --permission-prompt-tool ${APPROVAL_TOOL}`));
  assert.ok(args.join(' ').includes('--add-dir D:/s'));
  assert.deepEqual(args.slice(-2), ['--resume', 'r1']);
  assert.ok(!buildClaudeArgs({}).includes('--resume'));
});

test('codex json maps to normalized events', () => {
  assert.deepEqual(parseCodexLine({ type: 'thread.started', thread_id: 't1' }), [{ type: 'session', agentSessionId: 't1' }]);
  assert.deepEqual(parseCodexLine({ type: 'item.completed', item: { type: 'agent_message', text: 'pong' } }), [{ type: 'text', text: 'pong' }]);
  assert.deepEqual(parseCodexLine({ type: 'item.completed', item: { type: 'command_execution', command: 'npm test' } }), [
    { type: 'tool', name: 'shell', detail: 'npm test' },
  ]);
  assert.deepEqual(parseCodexLine({ type: 'item.completed', item: { type: 'file_change', changes: [{ path: 'C:/r/src/a.js' }] } }), [
    { type: 'tool', name: 'edit', detail: 'a.js' },
  ]);
  assert.deepEqual(parseCodexLine({ type: 'item.completed', item: { type: 'reasoning', text: 'x' } }), []);
  assert.deepEqual(parseCodexLine({ type: 'turn.completed' }), [{ type: 'result', text: null, isError: false }]);
  assert.deepEqual(parseCodexLine({ type: 'turn.failed', error: { message: 'boom' } }), [{ type: 'error', message: 'boom' }]);
});

test('codex resume passes sandbox through -c since resume has no -s', () => {
  const fresh = buildCodexArgs({ imagePath: 'a.png', addDirs: ['C:\\data\\s1'] });
  assert.deepEqual(fresh.slice(0, 2), ['exec', '--json']);
  assert.ok(fresh.includes('sandbox_mode="workspace-write"'));
  assert.ok(fresh.includes('sandbox_workspace_write.writable_roots=["C:\\\\data\\\\s1"]'));
  assert.equal(fresh.at(-1), '-');
  const resumed = buildCodexArgs({ resumeId: 't1', imagePath: 'a.png' });
  assert.deepEqual(resumed.slice(0, 2), ['exec', 'resume']);
  assert.deepEqual(resumed.slice(-4), ['-i', 'a.png', 't1', '-']);
  assert.ok(!resumed.includes('-s'));
});

test('Antigravity streams progress and reports the conversation, result and tool denials', () => {
  const step = (step_update) => parseAntigravityLine({ event: 'step_update', step_update });
  assert.deepEqual(parseAntigravityLine({ event: 'init', conversation_id: 'agy-test' }), [
    { type: 'session', agentSessionId: 'agy-test' },
  ]);
  assert.deepEqual(step({ step_type: 'agent_response', state: 'ACTIVE', text_delta: 'Working' }), [
    { type: 'text', text: 'Working' },
  ]);
  const tool_info = { name: 'run_command', parameters: { CommandLine: 'git status --short' } };
  assert.deepEqual(step({ step_type: 'tool', state: 'ACTIVE', tool_info }), []);
  assert.deepEqual(step({ step_type: 'tool', state: 'DONE', tool_info }), [
    { type: 'tool', name: 'run_command', detail: 'git status --short' },
  ]);
  assert.deepEqual(step({ step_type: 'tool', state: 'DONE', tool_info: { ...tool_info, error: { type: 'PERMISSION_DENIED' } } }), [
    { type: 'denied', name: 'run_command', detail: 'git status --short' },
  ]);
  assert.deepEqual(step({ step_type: 'tool', state: 'ERROR', tool_info: {
    ...tool_info, error: { type: 'TOOL_ERROR', message: 'permission check failed: user denied permission to run command' },
  } }), [{ type: 'denied', name: 'run_command', detail: 'git status --short' }]);
  assert.deepEqual(parseAntigravityLine({ event: 'result', result: { status: 'SUCCESS', conversation_id: 'agy-test', response: 'Done' } }), [
    { type: 'session', agentSessionId: 'agy-test' },
    { type: 'result', text: 'Done', isError: false },
  ]);
  assert.deepEqual(parseAntigravityLine({ event: 'result', result: { status: 'ERROR', error: 'Authentication required' } }), [
    { type: 'error', message: 'Authentication required' },
    { type: 'result', text: null, isError: true },
  ]);
});

test('Antigravity resumes the exact conversation and offers the CLI’s model variants', async () => {
  const models = parseAntigravityModels('Fetching available models...\r\ngemini-4-neon-high\tGemini 4 Neon (High)\r\n');
  const config = { antigravity: { enabled: true, label: 'Antigravity CLI', models } };
  const { antigravity } = createAdapters(config);
  assert.equal(antigravity.label, 'Antigravity CLI');
  assert.deepEqual(await antigravity.adapter.catalog(), [
    { id: '', label: 'Default', efforts: [] },
    { id: 'gemini-4-neon-high', label: 'Gemini 4 Neon (High)', efforts: [] },
  ]);
  assert.deepEqual(buildAntigravityArgs({ resumeId: 'agy-test', model: models[0].id, addDirs: ['C:/Sketchpad Data/s1'] }), [
    '--input-format', 'stream-json', '--output-format', 'stream-json', '--conversation', 'agy-test',
    '--model', 'gemini-4-neon-high', '--add-dir', 'C:/Sketchpad Data/s1',
  ]);
  assert.deepEqual(buildAntigravityArgs({}), ['--input-format', 'stream-json', '--output-format', 'stream-json']);
});

test('prompt tells the agent where the sketch is and where to put images', () => {
  const p = buildPrompt({ text: 'make it blue', imagePath: 'C:/s/sketch.png', outboxDir: 'C:/s/outbox/t1', projectName: 'garden' });
  assert.match(p, /sketch is at C:\/s\/sketch\.png/);
  assert.match(p, /Instruction: make it blue/);
  assert.match(p, /save a PNG or JPG in C:\/s\/outbox\/t1/);
  assert.match(buildPrompt({ imagePath: 'x', imageMode: 'attached', outboxDir: 'o' }), /attached as an image/);
  assert.match(buildPrompt({ outboxDir: 'o' }), /none given/);
});

test('model and effort reach the CLI flags', () => {
  const c = buildClaudeArgs({ model: 'opus', effort: 'xhigh' }).join(' ');
  assert.match(c, /--model opus --effort xhigh/);
  assert.ok(!buildClaudeArgs({}).includes('--effort'));
  assert.ok(!buildClaudeArgs({}).includes('--permission-mode'), 'no mode flag: inherit user settings');
  assert.match(buildClaudeArgs({ name: 'Sketchpad: x' }).join(' '), /--name Sketchpad: x/);
  const x = buildCodexArgs({ model: 'gpt-5.6-sol', effort: 'low', resumeId: 't1' });
  assert.ok(x.join(' ').includes('-m gpt-5.6-sol -c model_reasoning_effort="low"'));
  assert.ok(!buildCodexArgs({}).some((a) => a.startsWith('model_reasoning_effort')));
});

test('codex model list comes from `codex debug models` and hides hidden models', () => {
  const models = parseCodexModels({
    models: [
      { slug: 'b', display_name: 'B', visibility: 'list', priority: 2, supported_reasoning_levels: [{ effort: 'low' }] },
      { slug: 'hidden', visibility: 'hide', supported_reasoning_levels: [] },
      { slug: 'a', display_name: 'A', visibility: 'list', priority: 1, supported_reasoning_levels: [{ effort: 'low' }, { effort: 'ultra' }] },
    ],
  });
  assert.deepEqual(models.map((m) => m.id), ['a', 'b']);
  const cat = buildCatalog(models);
  assert.deepEqual(cat[0], { id: '', label: 'Default', efforts: ['low', 'ultra'] });
  assert.equal(checkChoice(cat, 'b', 'low'), null);
  assert.equal(checkChoice(cat, '', 'ultra'), null);
  assert.match(checkChoice(cat, 'b', 'ultra'), /not available for B/);
  assert.match(checkChoice(cat, 'nope', ''), /not available/);
});

test('context usage events: claude main-thread usage and window, codex input tokens', () => {
  const usage = { input_tokens: 10, cache_read_input_tokens: 1000, cache_creation_input_tokens: 200, output_tokens: 5 };
  assert.deepEqual(parseClaudeLine({ type: 'assistant', message: { content: [], usage } }), [{ type: 'usage', used: 1210 }]);
  assert.deepEqual(parseClaudeLine({ type: 'assistant', parent_tool_use_id: 'x', message: { content: [], usage } }), []);
  const result = parseClaudeLine({ type: 'result', result: 'ok', modelUsage: { m: { contextWindow: 1000000 } } });
  assert.deepEqual(result[0], { type: 'usage', used: null, window: 1000000 });
  assert.deepEqual(parseCodexLine({ type: 'turn.completed', usage: { input_tokens: 500 } })[0], { type: 'usage', used: 500 });
});

test('prompt lists uploaded files', () => {
  const prompt = buildPrompt({ text: 'look', outboxDir: '/out', uploads: [{ name: 'shot.png', path: '/s/upload-1.png' }] });
  assert.match(prompt, /- shot\.png: \/s\/upload-1\.png/);
});

test('a goal turn sends the bare /goal command and moves Sketchpad context out of the message', () => {
  assert.equal(goalCommand('  tests pass \n'), '/goal tests pass');
  const context = buildPrompt({ text: 'tests pass', outboxDir: 'C:/s/outbox/t1', projectName: 'garden', goal: true });
  assert.doesNotMatch(context, /Instruction:/);
  assert.doesNotMatch(context, /tests pass/, 'the goal text lives in the /goal message only');
  assert.match(context, /set a goal with \/goal/);
  assert.match(context, /save a PNG or JPG in C:\/s\/outbox\/t1/);
  // Claude: a file, and a fresh system prompt even on resume.
  const claude = buildClaudeArgs({ resumeId: 'r1', systemPromptFile: 'C:/run/system-context.md' });
  assert.ok(claude.join(' ').includes('--append-system-prompt-file C:/run/system-context.md --system-prompt-snapshot off'));
  assert.deepEqual(claude.slice(-2), ['--resume', 'r1']);
  assert.ok(!buildClaudeArgs({}).includes('--system-prompt-snapshot'));
  // Codex: the context follows the command in the same message.
  assert.equal(codexMessage('/goal tests pass', 'ctx'), '/goal tests pass\n\nctx');
  assert.equal(codexMessage('hello', null), 'hello');
});

test('a model list refreshes while the server runs, and a failed read is retried without losing the last list', async () => {
  let clock = 0;
  let offered = [];
  let reads = 0;
  const model = (id) => ({ id, label: id, efforts: [] });
  const catalog = createCatalog(async () => { reads += 1; return offered; }, { now: () => clock, freshMs: 1000, retryMs: 100 });
  const ids = async () => (await catalog()).map((m) => m.id);
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(await ids(), [''], 'the CLI failed at startup');
  offered = [model('one')];
  assert.deepEqual(await ids(), ['']);
  assert.equal(reads, 1, 'not asked again straight away');
  clock = 100;
  await ids(); await settle();
  assert.deepEqual(await ids(), ['', 'one']);
  offered = [model('one'), model('two')];
  clock = 1200;
  await ids(); await settle();
  assert.deepEqual(await ids(), ['', 'one', 'two']);
  offered = [];
  clock = 3000;
  await ids(); await settle();
  assert.deepEqual(await ids(), ['', 'one', 'two'], 'keeps the last good list');
});
