import { CHECK_IN_FILE, MIN_CHECK_IN_MINUTES, MAX_CHECK_IN_MINUTES, DEFAULT_QUIET_MINUTES } from '../../shared/check-in.js';
import { REPEAT_DONE_FILE } from '../../shared/repeat.js';

/** The message for a goal turn. Each CLI only treats /goal as a command at the very start of the message. */
export function goalCommand(text) {
  return `/goal ${text.trim()}`;
}

/** `/goal clear` and friends control the current goal; they go alone, without Sketchpad's context. */
export function isGoalControl(text) {
  return /^(clear|pause|resume)$/i.test(text.trim());
}

/**
 * The message an agent receives with each sketch.
 * imageMode: 'path' (agent opens the file itself) or 'attached' (the CLI attaches it).
 * goal: the message itself is a /goal command, so this text goes to the agent as extra
 * system instructions instead and refers to the goal rather than repeating it.
 */
export function buildPrompt({ text, imagePath, imageMode = 'path', outboxDir, projectName, reviewPath, uploads = [], checkIn = false, checkInReason = null, handoff = null, goal = false, chatRefs = [], repeat = null, userName = null }) {
  const name = userName?.trim() || 'The user';
  const lines = [checkIn
    ? `[Sketchpad] Check-in you booked earlier. ${name} did not send this; Sketchpad sent your note back ${checkInReason ? `because ${checkInReason}` : 'on schedule'}.`
    : `[Sketchpad] ${name} sent this from their tablet sketchpad.`];
  if (projectName) lines.push(`Project: ${projectName}`);
  if (imagePath) {
    lines.push(
      imageMode === 'attached'
        ? 'Their sketch is attached as an image. Look at it before answering.'
        : `Their sketch is at ${imagePath}. Open it with your file-reading tool and look at it before answering.`,
    );
  }
  if (uploads.length) {
    lines.push(`${name} attached these files. Open them with your file-reading tool as needed:`, ...uploads.map((u) => `- ${u.name}: ${u.path}`));
  }
  if (reviewPath) {
    lines.push(`${name} is reviewing a 3D model. Read the saved model review at ${reviewPath}. It records the source paths, named parts, geometry revision, surface positions and normals, saved camera views and comments. Coordinates use the documented model frame and units. Resolved pins remain as context. Check the stale flag before applying old coordinates to a new model revision.`);
  }
  if (handoff) {
    lines.push('', handoff.fresh && handoff.toAgent === handoff.fromAgent
      ? `${name} started a fresh ${handoff.toAgent} session for Sketchpad chat ${handoff.sessionId} to clear the old context.`
      : `${name} handed off Sketchpad chat ${handoff.sessionId} from ${handoff.fromAgent}${handoff.fresh ? ' and asked for a fresh session' : ''}.`);
    if (handoff.fromAgentSessionId) lines.push(`Previous harness session ID: ${handoff.fromAgentSessionId}`);
    lines.push(`Read the conversation from the turns in ${handoff.historyPath} before handoff message ${handoff.userTurnId}. Use the prior messages and replies to recover decisions and unfinished work. Read older steps or attached files only if needed.`,
      '', `Instruction: ${text.trim() || 'Review the chat and continue any unfinished work. If nothing is pending, confirm you are ready.'}`, '');
  } else if (checkIn) {
    lines.push('', `Your note: ${text.trim()}`, '',
      `Check the work now. If it finished, report the result and do the follow-up in your note (for example, publish). If it is still running, give ${name} a one-line progress update and book another check-in. If it is blocked or failed, say what is needed and do not book another.`, '');
  } else if (goal) {
    lines.push('', `${name} set a goal with /goal in their message. Keep working until the goal is met.`, '');
  } else {
    lines.push('', `Instruction: ${text?.trim() || '(none given; work out what the sketch asks for)'}`, '');
  }
  if (repeat) {
    const until = new Date(repeat.until).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
    lines.push(`This is run ${repeat.run} of a repeating instruction. Sketchpad starts a fresh chat with it every ${repeat.everyMinutes} minutes until ${until}, once the previous run has finished. Earlier runs may have done part of the work, so check the current state of the project first and carry on from there. When the work is fully done, save ${REPEAT_DONE_FILE} in ${outboxDir} to stop further runs.`, '');
  }
  if (chatRefs.length) {
    lines.push(`${name} referred to other Sketchpad chats. Each one's history is a JSON file: \`turns\` lists the messages in order, each with \`role\` (user or agent) and \`text\`, and \`log\` holds that agent's tool steps. Read the texts first and the logs only if needed.`,
      ...chatRefs.map((r) => `- ${r.id} (${r.projectName ? `${r.projectName}: ` : ''}"${r.title}"): ${r.historyPath}`), '');
  }
  lines.push(
    'How to reply:',
    `- ${name} reads your reply on a tablet. Keep the final message short and lead with the result.`,
    `- To show them an image (screenshot, render, diagram, annotated copy of their sketch), save a PNG or JPG in ${outboxDir}. Every image saved there appears under your reply.`,
    `- To return a revised 3D part, save an STL in millimeters in ${outboxDir}. It appears in the session's Models list.`,
    `- Nothing wakes you after this reply ends, so never promise to report back later. If you leave work running (a background job, a render, another agent), save ${CHECK_IN_FILE} in ${outboxDir} as {"minutes": 20, "note": "what to check and what to do when it's done"}. Sketchpad sends the note back to you after that many minutes (${MIN_CHECK_IN_MINUTES} to ${MAX_CHECK_IN_MINUTES}). Pick a time near when the work should finish.`,
    `- If you can watch the work, add "until" so Sketchpad sends the note as soon as it ends instead of guessing a time: {"minutes": 240, "note": "...", "until": {"pid": 1234, "file": "C:/path/agent.jsonl", "contains": "\\"type\\":\\"result\\""}}. It fires as soon as the process exits or the file contains the text; "minutes" becomes the latest time. Give either or both. Use the PID of the long-running process itself (for example from Start-Process -PassThru), not a launcher that exits straight away. With a file, it also fires if the file goes ${DEFAULT_QUIET_MINUTES} minutes without changing (set "quietMinutes" to change that, 0 for off).`,
    "- Start long jobs as detached processes that outlive this reply. Your CLI's own background tasks stop when the reply ends.",
  );
  return lines.join('\n');
}
