import { PLAN_FENCE, describeWhen, formatTime } from '../shared/schedule.js';

const LATE_MS = 5 * 60_000;

// Leave these for the user's OK unless they asked for the step.
const CANNOT_UNDO = 'publishing or deploying, sending messages, spending money, deleting data or starting a print';

const PLAN_BLOCK = `End your reply with one block in exactly this form. It must be valid JSON, with line breaks inside strings written as \\n:
\`\`\`${PLAN_FENCE}
{"plan": "markdown steps", "questions": [{"question": "...", "assumption": "what the run does if the user doesn't answer"}], "needs": ["..."]}
\`\`\``;

const answersText = (questions) => questions.map((q) => (q.answer
  ? `- ${q.question}\n  the user's answer: ${q.answer}`
  : `- ${q.question}\n  Not answered. Assume: ${q.assumption || 'your best judgement'}`)).join('\n');

const timing = (schedule) => `${describeWhen(schedule.when)}${schedule.nextAt ? `; next run ${formatTime(schedule.nextAt)}` : ''}`;

/** For the explorer: look, plan and ask, but never hold the run up. */
export function explorePrompt(schedule) {
  const recurring = schedule.when.type === 'recurring';
  return `This is the planning step for a scheduled task. A separate agent will do the work later (${timing(schedule)}), whether or not the user replies. Do not do the work now. You have read-only access, so don't try to change anything.

1. Look through the project for what the run will need: its status and instruction files, the relevant code and data, recent commits, and anything that would block the work.
2. Write a short plan the run can follow without you. Name the files and commands, and say how to check that it worked. It should still hold if the project moves on before the run${recurring ? ', and for every later run' : ''}.
3. Ask the user only what would change the work: at most five questions, and none is fine. Give each one the assumption the run will use if they don't answer. If something really needs them, such as a login or hardware, make the assumption the part of the work that can go ahead without it.
4. In "needs", list anything the run is likely to need the user's permission for on the tablet. A request they don't answer within 10 minutes is denied.

Steps that can't be undone (${CANNOT_UNDO}): if the user's instruction asks for one, plan it in and don't ask again. Otherwise plan to prepare everything and leave that step for their OK.

${PLAN_BLOCK}
Keep anything before the block to a sentence or two.`;
}

/** For the run: the plan, the user's answers and how the last run went. */
export function runPrompt(schedule, { dueAt, now, planHistory = null, previous = null }) {
  const { plan } = schedule;
  const parts = [`This is a scheduled task (${describeWhen(schedule.when)}). The user may not be at the tablet, so don't stop to ask them anything: choose sensibly and carry on.`];
  if (now - dueAt > LATE_MS) parts.push(`It was due ${formatTime(dueAt)} and is running late.`);
  if (plan.text) {
    parts.push(`An explorer planned this earlier.${plan.edited ? ' the user edited the plan.' : ''} The project may have changed since, so check its current state first and adapt.\n\nPlan:\n${plan.text}`);
  } else {
    parts.push('There is no plan from the explorer. Look through the project and plan it yourself first.');
  }
  if (plan.questions.length) parts.push(`Questions the explorer asked:\n${answersText(plan.questions)}`);
  if (planHistory) parts.push(`If the plan is unclear, the planning chat is in ${planHistory} (\`turns\` lists the messages).`);
  if (previous) {
    parts.push(`The previous run started ${formatTime(previous.startedAt)} and ended as "${previous.status}". Its chat is in ${previous.historyPath}. Its reply:\n${previous.text || '(none)'}`);
  }
  parts.push(`Steps that can't be undone (${CANNOT_UNDO}): do one only if the user's instruction${plan.edited ? ', their edited plan' : ''} or one of their answers asks for it. If so, go ahead without asking again. A plan or assumption written by the explorer does not count as asking. Otherwise prepare everything, leave that step, and say what is ready for their OK.`);
  parts.push('In your final message, list any assumptions you made in place of an answer from the user.');
  return parts.join('\n\n');
}

/** For a message the user sends in the planning chat while the task is still booked. */
export function followUpPrompt(schedule) {
  const { plan } = schedule;
  const questions = plan.questions.length ? `\n\nQuestions so far:\n${answersText(plan.questions)}` : '';
  return `This chat plans a scheduled task (${timing(schedule)}) that a separate agent will do. The user's message is about that plan. Don't start the work here unless they ask you to.

The saved plan${plan.edited ? ', which the user edited' : ''}:
${plan.text || '(none yet)'}${questions}

If their message changes the plan or answers a question, work it into the plan as their decision, drop the questions it settles, and give the whole plan again. Without a new block the saved plan stays as it is. ${PLAN_BLOCK}`;
}
