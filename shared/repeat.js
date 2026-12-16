/**
 * Repeating instructions: a fresh chat with the same instruction every N minutes until an end
 * time. A run that finds the work complete saves REPEAT_DONE_FILE in its outbox to stop them.
 */
export const REPEAT_DONE_FILE = 'repeat-done.txt';
export const MIN_REPEAT_MINUTES = 5;
export const MAX_REPEAT_MINUTES = 24 * 60;
export const MAX_REPEAT_SPAN_MS = 7 * 24 * 60 * 60_000;
export const REPEAT_INTERVALS = [15, 30, 60, 120, 240];
