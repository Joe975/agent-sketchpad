import { MAX_ACTIVE_HELPERS } from '../shared/helpers.js';

/** The tools an ordinary chat's agent gets for helper chats. The server runs them in HelperChats.call (helper-chats.js). */

export const HELPER_SERVER = 'sketchpad-helpers';

const HELPER = { type: 'string', description: 'Helper chat ID, for example my6x0j2k-5126326c' };
const TEXT = { type: 'string', description: "The full instruction. The helper sees only this and its own history, so include the goal, the files to read, what is out of scope and how to check the work. Keep the user's words where they matter." };
const ATTACH = {
  type: 'array', items: { type: 'string' },
  description: 'Attachments of the message you are answering to send with it: "sketch", or a file name. For any other file, give its full path in the text.',
};
const tool = (name, description, properties = {}, required = []) => ({
  name, description, inputSchema: { type: 'object', properties, required },
});

/** Tools that change something, as opposed to looking. */
export const ACTIONS = new Set(['start_helper', 'reply_to_helper', 'stop_helper']);

export const TOOLS = [
  tool('start_helper', `Start another agent on a job, in its own Sketchpad chat that the user can open, answer and stop. Only when the user asked for helpers or for the work to be split, or as a later step of a plan they approved. Up to ${MAX_ACTIVE_HELPERS} can be active at once. You get its result as a new message when it finishes.`, {
    title: { type: 'string', description: 'Short name for the job, as the user will see it in their chat list' },
    text: TEXT,
    own_copy: { type: 'boolean', description: 'true gives it its own git worktree and branch, made from the last commit, so it cannot overwrite other work. Use it for every helper that will change files in the repo. Uncommitted changes are not in it.' },
    agent: { type: 'string', description: 'Agent ID from list_agents. Leave out for the same agent as this chat.' },
    model: { type: 'string', description: 'Model ID from list_agents. Leave out for the default.' },
    effort: { type: 'string', description: 'Effort from list_agents. Leave out for the default.' },
    project: { type: 'string', description: 'Project ID, only for work in a different project from this chat' },
    attach: ATTACH,
  }, ['title', 'text', 'own_copy']),
  tool('list_agents', 'The agents, models and efforts a helper can use.'),
  tool('list_helpers', "This chat's helpers and what each is doing."),
  tool('read_helper', 'The last messages of one of your helpers, in full.', {
    helper: HELPER,
    messages: { type: 'integer', description: 'How many messages, 1 to 20. Default 4.' },
  }, ['helper']),
  tool('reply_to_helper', 'Send a message to one of your helpers, to answer it, correct it or give it the next step. If it is busy, the message is queued.', {
    helper: HELPER, text: TEXT, attach: ATTACH,
  }, ['helper', 'text']),
  tool('stop_helper', 'Stop one of your helpers, including any check-in it has booked and any messages queued for it.', { helper: HELPER }, ['helper']),
];
