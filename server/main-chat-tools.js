/** The tools the main chat's agent gets. The server runs them in MainChat.call (main-chat.js). */

const CHAT = { type: 'string', description: 'Chat ID, for example my6x0j2k-5126326c' };
const TEXT = { type: 'string', description: "The full instruction. The chat's agent sees only this and its own history, so include what it needs." };
const ATTACH = {
  type: 'array', items: { type: 'string' },
  description: 'Attachments of the message you are answering to send with it: "sketch", or a file name as listed there. The other chat cannot see them otherwise.',
};
const AGENT_OPTIONS = {
  agent: { type: 'string', description: 'Leave out for the usual agent. Set only if the user named one.' },
  model: { type: 'string', description: 'Leave out for the default. Set only if the user named one.' },
  effort: { type: 'string', description: 'Leave out for the default. Set only if the user named one.' },
};
const tool = (name, description, properties = {}, required = []) => ({
  name, description, inputSchema: { type: 'object', properties, required },
});

/** Tools that act on other chats. They only work in a turn the user sent themselves. */
export const ACTIONS = new Set(['start_chat', 'reply_to_chat', 'stop_chat', 'mark_read']);

export const TOOLS = [
  tool('list_chats', "The user's other Sketchpad chats, newest first: ID, title, project, state, whether they have opened the last reply, their last message and an excerpt of the last reply.", {
    hours: { type: 'number', description: 'Chats active in the last this many hours. Default 48.' },
    project: { type: 'string', description: 'Only this project ID' },
    state: { type: 'string', enum: ['all', 'working', 'unopened'], description: 'Default all' },
    offset: { type: 'integer', description: 'Skip this many, for the next page' },
  }),
  tool('read_chat', 'The last messages of one chat, in full.', {
    chat: CHAT,
    messages: { type: 'integer', description: 'How many messages, 1 to 20. Default 4.' },
  }, ['chat']),
  tool('list_projects', 'Every project ID a chat can work in, most recently active first.'),
  tool('start_chat', 'Start a new chat in a project. Only when the user asked for it in this message.', {
    project: { type: 'string', description: 'Project ID from list_projects' },
    text: TEXT,
    title: { type: 'string', description: 'Short name for the chat' },
    attach: ATTACH,
    ...AGENT_OPTIONS,
  }, ['project', 'text']),
  tool('reply_to_chat', 'Send a message to an existing chat. If its agent is busy, the message is queued. Only when the user asked for it in this message.', {
    chat: CHAT, text: TEXT, attach: ATTACH,
  }, ['chat', 'text']),
  tool('stop_chat', "Stop a chat's running agent. Only when the user asked for it in this message.", { chat: CHAT }, ['chat']),
  tool('mark_read', 'Mark chats as opened, so they leave their To read list. Only when the user asked for it in this message.', {
    chats: { type: 'array', items: { type: 'string' }, description: 'Chat IDs' },
  }, ['chats']),
  tool('suggest', 'Show up to five suggested next steps under your reply, each with a Start button for the user. Nothing runs until they tap it. Calling it again replaces the list.', {
    items: {
      type: 'array', minItems: 1, maxItems: 5,
      items: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'What this does, in a few plain words' },
          why: { type: 'string', description: 'One short sentence: why now' },
          chat: { type: 'string', description: 'Chat ID to continue. Leave out to start a new chat.' },
          project: { type: 'string', description: 'Project ID for a new chat. Leave out when continuing one.' },
          text: TEXT,
        },
        required: ['title', 'text'],
      },
    },
  }, ['items']),
  tool('save_notes', "Replace your notes. They are shown to the user and given to you with every message, and are your only memory from one day to the next. Keep standing wishes for this chat and open items. Project facts belong in the project's own files.", {
    text: { type: 'string', description: 'All of your notes, up to 4,000 characters' },
  }, ['text']),
];
