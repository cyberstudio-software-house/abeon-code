import { isMarkdownPath } from './fileText';

export type FileLinkAction = 'preview' | 'system' | 'editor';

export type TerminalCell = { x: number; width: number };
export type TerminalRow = { text: string; cells: TerminalCell[]; wrapped: boolean };
export type CellPosition = { x: number; y: number };
export type FileLinkHit = {
  path: string;
  line?: number;
  col?: number;
  text: string;
  start: CellPosition;
  end: CellPosition;
};
export type JoinedFileLink = FileLinkHit & { breaksInsidePath: boolean };
export type FileLinkScan = { links: FileLinkHit[]; joined: JoinedFileLink[] };
export type BufferLineLike = {
  length: number;
  isWrapped: boolean;
  getCell(x: number): { getChars(): string; getWidth(): number } | undefined;
};

type PlacedCell = TerminalCell & { y: number };
type Unit = { first: number; last: number; text: string; cells: PlacedCell[] };
type Found = { hit: FileLinkHit; from: number; to: number };

const IMAGE_PATH_RE = /\.(png|jpe?g|gif|webp|svg)$/i;
const SYSTEM_VIEWER_PATH_RE = /\.pdf$/i;
const FILE_PATH_RE = /((?:\.\.?\/|~\/|\/|[\w@.-]+\/)[\w@.\/-]*\.\w{1,10})(?::(\d+)(?::(\d+))?|\((\d+)[,:](\d+)\))?/g;
const URL_SCHEME_RE = /:\/\//;
const TRAILING_PUNCTUATION_RE = /^[.,;:!?)\]}'"`]*$/;
const PATH_CHAR_RE = /[\w@.\/~-]/;
const HARD_BREAK_EDGE_COLUMNS = 4;
const MAX_HARD_BREAKS = 3;
const MAX_WRAPPED_ROWS = 64;

export function fileLinkAction(path: string, line?: number): FileLinkAction {
  if (IMAGE_PATH_RE.test(path)) return 'preview';
  if (isMarkdownPath(path)) return line === undefined ? 'preview' : 'editor';
  if (SYSTEM_VIEWER_PATH_RE.test(path)) return 'system';
  return 'editor';
}

export function terminalRowFromLine(line: BufferLineLike): TerminalRow {
  let text = '';
  const cells: TerminalCell[] = [];
  for (let x = 0; x < line.length; x++) {
    const cell = line.getCell(x);
    if (!cell) break;
    const width = cell.getWidth();
    if (width === 0) continue;
    const chars = cell.getChars() || ' ';
    text += chars;
    for (let i = 0; i < chars.length; i++) cells.push({ x, width });
  }
  return { text, cells, wrapped: line.isWrapped };
}

export function scanFileLinks(
  getRow: (y: number) => TerminalRow | undefined,
  y: number,
  cols: number,
): FileLinkScan {
  const cache = new Map<number, TerminalRow | undefined>();
  const row = (index: number) => {
    if (!cache.has(index)) cache.set(index, index < 0 ? undefined : getRow(index));
    return cache.get(index);
  };
  const center = unitAt(row, y);
  if (!center) return { links: [], joined: [] };

  const units = [center];
  for (let i = 0; i < MAX_HARD_BREAKS; i++) {
    const previous = unitAt(row, units[0].first - 1);
    if (!previous || !breaksHard(row(previous.last)!, row(units[0].first)!, cols)) break;
    units.unshift(previous);
  }
  for (let i = 0; i < MAX_HARD_BREAKS; i++) {
    const tail = units[units.length - 1];
    const next = unitAt(row, tail.last + 1);
    if (!next || !breaksHard(row(tail.last)!, row(next.first)!, cols)) break;
    units.push(next);
  }

  const touchesRow = ({ hit }: Found) => hit.start.y <= y + 1 && y + 1 <= hit.end.y;
  const links = findPaths(center.text, center.cells).filter(touchesRow).map(found => found.hit);
  if (units.length === 1) return { links, joined: [] };

  const { text, cells, breaks } = joinUnits(units);
  const joined = findPaths(text, cells).flatMap(found => {
    const at = breaks.find(index => found.from < index && index < found.to);
    if (at === undefined || !touchesRow(found)) return [];
    return [{ ...found.hit, breaksInsidePath: endsInsidePath(text.slice(found.from, at)) }];
  });
  return { links, joined };
}

export function mergeJoinedLinks(links: FileLinkHit[], joined: JoinedFileLink[], exists: boolean[]): FileLinkHit[] {
  const used = joined.filter((link, index) => link.breaksInsidePath || exists[index]);
  return [...links.filter(link => !used.some(other => overlaps(link, other))), ...used];
}

function endsInsidePath(head: string): boolean {
  if (!head.includes('/')) return false;
  const pattern = new RegExp(FILE_PATH_RE.source, 'g');
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(head)) !== null) {
    if (TRAILING_PUNCTUATION_RE.test(head.slice(match.index + match[0].length))) return false;
  }
  return true;
}

function unitAt(row: (index: number) => TerminalRow | undefined, y: number): Unit | undefined {
  if (!row(y)) return undefined;
  let first = y;
  while (y - first < MAX_WRAPPED_ROWS && row(first)?.wrapped && row(first - 1)) first--;
  let last = y;
  while (last - y < MAX_WRAPPED_ROWS && row(last + 1)?.wrapped) last++;

  let text = '';
  const cells: PlacedCell[] = [];
  for (let index = first; index <= last; index++) {
    const current = row(index)!;
    text += current.text;
    for (const cell of current.cells) cells.push({ ...cell, y: index });
  }
  return { first, last, text, cells };
}

function breaksHard(before: TerminalRow, after: TerminalRow, cols: number): boolean {
  const end = before.text.trimEnd().length - 1;
  if (end < 0 || !PATH_CHAR_RE.test(before.text[end])) return false;
  const cell = before.cells[end];
  if (cell.x + cell.width <= cols - HARD_BREAK_EDGE_COLUMNS) return false;
  const start = after.text.search(/\S/);
  return start >= 0 && PATH_CHAR_RE.test(after.text[start]);
}

function joinUnits(units: Unit[]): { text: string; cells: PlacedCell[]; breaks: number[] } {
  let text = '';
  const cells: PlacedCell[] = [];
  const breaks: number[] = [];
  units.forEach((unit, index) => {
    const from = index === 0 ? 0 : unit.text.search(/\S/);
    const to = index === units.length - 1 ? unit.text.length : unit.text.trimEnd().length;
    if (index > 0) breaks.push(text.length);
    text += unit.text.slice(from, to);
    cells.push(...unit.cells.slice(from, to));
  });
  return { text, cells, breaks };
}

function findPaths(text: string, cells: PlacedCell[]): Found[] {
  const found: Found[] = [];
  const pattern = new RegExp(FILE_PATH_RE.source, 'g');
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    const from = match.index;
    const to = from + match[0].length;
    if (URL_SCHEME_RE.test(text.slice(Math.max(0, from - 10), from))) continue;
    const first = cells[from];
    const last = cells[to - 1];
    found.push({
      from,
      to,
      hit: {
        path: match[1],
        line: toNumber(match[2] ?? match[4]),
        col: toNumber(match[3] ?? match[5]),
        text: match[0],
        start: { x: first.x + 1, y: first.y + 1 },
        end: { x: last.x + last.width, y: last.y + 1 },
      },
    });
  }
  return found;
}

function toNumber(value: string | undefined): number | undefined {
  return value === undefined ? undefined : parseInt(value, 10);
}

function isBefore(a: CellPosition, b: CellPosition): boolean {
  return a.y < b.y || (a.y === b.y && a.x < b.x);
}

function overlaps(a: FileLinkHit, b: FileLinkHit): boolean {
  return !isBefore(a.end, b.start) && !isBefore(b.end, a.start);
}
