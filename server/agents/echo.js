import fs from 'node:fs';
import path from 'node:path';
import { buildCatalog } from './models.js';
import { PLAN_FENCE } from '../../shared/schedule.js';

/** A plan with one question, as an explorer would send it. "[noplan]" leaves the block out. */
function explorerReply(text) {
  const plan = { plan: `1. Check the notes.\n2. ${text}`, questions: [{ question: 'Which notes come first?', assumption: 'The newest ones.' }], needs: ['Running the export script'] };
  return `Looked through the project.${text.includes('[noplan]') ? '' : `\n\n\`\`\`${PLAN_FENCE}\n${JSON.stringify(plan)}\n\`\`\``}`;
}

/**
 * Test agent: replies with the instruction and returns the sketch as an image.
 * If the instruction contains "[approval]" it asks the tablet for permission first,
 * through the same endpoint the Claude approval MCP server uses.
 */
export function createEchoAdapter(cfg = {}) {
  return {
    id: 'echo',
    imageMode: 'path',
    mainChat: true,
    canLead: () => true,
    catalog: async () => buildCatalog([{ id: 'echo-small', label: 'Echo small', efforts: ['low', 'high'] }]),
    start({ prompt, systemContext, text, imagePath, outboxDir, resumeId, approval, requestApproval, model, effort, readOnly, onEvent }) {
      let cancelled = false;
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const done = (async () => {
        onEvent({ type: 'session', agentSessionId: resumeId ?? `echo-${Date.now()}` });
        onEvent({ type: 'usage', used: 50_000, window: 200_000 });
        await wait(cfg.delayMs ?? 50);
        if (cancelled) return { code: null, cancelled: true };
        let note = '';
        if (approval && text?.includes('[approval]')) {
          onEvent({ type: 'tool', name: 'Bash', detail: 'echo approved' });
          const res = await fetch(approval.url, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ secret: approval.secret, tool_name: 'Bash', input: { command: 'echo approved' } }),
          }).then((r) => r.json());
          note = res.behavior === 'allow' ? ' (approved)' : ' (denied)';
        }
        // "[app]" asks to control an app on screen, as Codex does.
        if (text?.includes('[app]')) {
          const { allow } = await requestApproval({ toolName: 'Screen control', input: { app: 'mspaint.exe' }, detail: 'Allow Echo to use Paint?',
            app: { id: 'mspaint.exe', label: 'Paint' } });
          note = allow ? ' (app allowed)' : ' (app denied)';
        }
        if (cancelled) return { code: null, cancelled: true };
        if (imagePath) {
          fs.mkdirSync(outboxDir, { recursive: true });
          fs.copyFileSync(imagePath, path.join(outboxDir, 'echo.png'));
          onEvent({ type: 'tool', name: 'Write', detail: 'echo.png' });
        }
        const picked = model || effort ? ` {${[model, effort].filter(Boolean).join(' ')}}` : '';
        const goal = !prompt?.startsWith('/goal ') ? '' : systemContext ? ' [goal]' : ' [goal command]';
        const reply = readOnly ? explorerReply(text) : `Echo${note}: ${text || '(no text)'}${goal}${resumeId ? ' [resumed]' : ''}${picked}`;
        // "[notice]" mimics a resumed Claude session that first answers a queued background-task notice.
        if (text?.includes('[notice]')) onEvent({ type: 'result', text: 'The old background job stopped.', isError: false });
        onEvent({ type: 'text', text: reply });
        onEvent({ type: 'result', text: reply, isError: false });
        return { code: 0, cancelled: false };
      })();
      return {
        cancel() {
          cancelled = true;
        },
        done,
      };
    },
  };
}
