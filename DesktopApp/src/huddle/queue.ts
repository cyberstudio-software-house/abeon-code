import type { HuddleCard } from '../types';

export const MAX_WAITING = 4;
export const CLICK_GUARD_MS = 400;
export const RESULT_MS = 900;
export const CONFIRM_TIMEOUT_MS = 3_000;
export const MAX_COMMAND_LINES = 6;
const CHARS_PER_LINE = 40;

export type Queue = { open: HuddleCard | null; waiting: HuddleCard[]; hidden: number };

export function arrange(cards: HuddleCard[], openId: string | null): Queue {
  const open = cards.find(card => card.id === openId) ?? cards[0] ?? null;
  const rest = cards.filter(card => card !== open);
  return { open, waiting: rest.slice(0, MAX_WAITING), hidden: Math.max(0, rest.length - MAX_WAITING) };
}

export function isLongText(text: string): boolean {
  const rows = text.split('\n').reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / CHARS_PER_LINE)), 0);
  return rows > MAX_COMMAND_LINES;
}
