import { describe, expect, it } from 'vitest';
import { fileLinkAction, mergeJoinedLinks, scanFileLinks, type TerminalRow } from './terminalFileLinks';

const COLS = 60;

const row = (text: string, wrapped = false): TerminalRow => {
  const padded = text.padEnd(COLS);
  return { text: padded, cells: Array.from({ length: padded.length }, (_, x) => ({ x, width: 1 })), wrapped };
};

const scan = (rows: TerminalRow[], y: number) => scanFileLinks(index => rows[index], y, COLS);

const at = (x: number, y: number) => ({ x, y });

describe('scanFileLinks', () => {
  it('finds a path with a location on one row', () => {
    const { links, joined } = scan([row('error at src/main.ts:10:2 here')], 0);

    expect(links).toEqual([
      { path: 'src/main.ts', line: 10, col: 2, text: 'src/main.ts:10:2', start: at(10, 1), end: at(25, 1) },
    ]);
    expect(joined).toEqual([]);
  });

  it('joins a path the terminal wrapped', () => {
    const path = '/home/u/projects/demo/docs/superpowers/specs/2026-11-28-terminal-file-preview-design.md';
    const rows = [row(`cat ${path.slice(0, 56)}`), row(path.slice(56), true)];

    for (const y of [0, 1]) {
      const { links, joined } = scan(rows, y);
      expect(links).toEqual([
        { path, line: undefined, col: undefined, text: path, start: at(5, 1), end: at(path.length - 56, 2) },
      ]);
      expect(joined).toEqual([]);
    }
  });

  it('offers a path Claude broke at the right edge as a joined link', () => {
    const rows = [
      row('● Zapisalem specyfikacje w docs/superpowers/specs/2026-11-28'),
      row('  -terminal-file-preview-design.md i obrazek'),
    ];
    const path = 'docs/superpowers/specs/2026-11-28-terminal-file-preview-design.md';

    for (const y of [0, 1]) {
      const { links, joined } = scan(rows, y);
      expect(links).toEqual([]);
      expect(joined).toEqual([
        { path, line: undefined, col: undefined, text: path, start: at(28, 1), end: at(34, 2), breaksInsidePath: true },
      ]);
    }
  });

  it('knows a row that ends inside a directory name was broken inside a path', () => {
    const head = '/tmp/claude-1000/-home-u-demo/e5155ada/scratchpad';
    const rows = [row(`${'  Zrzut w '.padEnd(COLS - head.length)}${head}`), row('  /discount-card-column.png. Wypchnac?')];

    const { links, joined } = scan(rows, 1);

    expect(links.map(link => link.path)).toEqual(['/discount-card-column.png']);
    expect(joined.map(link => [link.path, link.breaksInsidePath])).toEqual([
      [`${head}/discount-card-column.png`, true],
    ]);
  });

  it('does not treat a whole path followed by a sentence as broken', () => {
    const path = '/tmp/claude-1000/-home-u-demo/e5155ada/scratchpad/card.png';
    const rows = [row(`${''.padEnd(COLS - path.length - 1)}${path}.`), row('  Wypchnąć zmianę na produkcję?')];

    const { joined } = scan(rows, 0);

    expect(joined.map(link => [link.path, link.breaksInsidePath])).toEqual([[`${path}.Wypchn`, false]]);
  });

  it('does not treat a word before a path that starts the next row as part of it', () => {
    const rows = [row(`${'Zrzut jest w pliku'.padStart(COLS)}`), row('/tmp/abeoncode-images/c1d27a43.png')];

    const { links, joined } = scan(rows, 1);

    expect(links.map(link => link.path)).toEqual(['/tmp/abeoncode-images/c1d27a43.png']);
    expect(joined.map(link => [link.path, link.breaksInsidePath])).toEqual([
      ['pliku/tmp/abeoncode-images/c1d27a43.png', false],
    ]);
  });

  it('joins the prompt layout, which stops two columns short of the edge', () => {
    const rows = [
      row('❯ Zobacz /tmp/abeoncode-images/c1d27a43-abcd-433b-8d59-6ff'),
      row('  2b753bfaa.png prosze'),
    ];

    const { joined } = scan(rows, 1);

    expect(joined.map(link => [link.path, link.start, link.end])).toEqual([
      ['/tmp/abeoncode-images/c1d27a43-abcd-433b-8d59-6ff2b753bfaa.png', at(10, 1), at(15, 2)],
    ]);
  });

  it('keeps the row link when the next row may just be prose', () => {
    const own = 'src/lib/terminalFileLinks.ts';
    const rows = [row(`● ${'Zmienilem plik'.padEnd(COLS - 2 - own.length)}${own}`), row('  i dodalem testy.')];

    const { links, joined } = scan(rows, 0);

    expect(links.map(link => link.path)).toEqual([own]);
    expect(joined.map(link => [link.path, link.breaksInsidePath])).toEqual([['src/lib/terminalFileLinks.tsi', false]]);
  });

  it('follows a path across more than one break', () => {
    const path = '/home/pszweda/projects/cyberstudio/AbeonCode/DesktopApp/src/components/terminal/'
      + 'a-very-long-directory-name-for-wrapping/TerminalView.test.tsx';
    const rows = [
      row(`● ${path.slice(0, 58)}`),
      row(`  ${path.slice(58, 116)}`),
      row(`  ${path.slice(116)} koniec`),
    ];

    const { joined } = scan(rows, 2);

    expect(joined.map(link => [link.path, link.start, link.end])).toEqual([
      [path, at(3, 1), at(2 + path.length - 116, 3)],
    ]);
  });

  it('does not join rows that end before the edge', () => {
    const { links, joined } = scan([row('  src/a.ts'), row('  src/b.ts')], 0);

    expect(links.map(link => link.path)).toEqual(['src/a.ts']);
    expect(joined).toEqual([]);
  });

  it('does not join when the next row does not go on with a path', () => {
    const edge = row('● Zapisalem specyfikacje w docs/superpowers/specs/2026-11-28');

    expect(scan([edge, row('')], 0).joined).toEqual([]);
    expect(scan([edge, row('  — koniec')], 0).joined).toEqual([]);
  });

  it('maps the cells of wide characters', () => {
    const text = '漢 src/a.ts';
    const wide: TerminalRow = {
      text,
      cells: [{ x: 0, width: 2 }, ...Array.from({ length: text.length - 1 }, (_, i) => ({ x: i + 2, width: 1 }))],
      wrapped: false,
    };

    const { links } = scanFileLinks(index => (index === 0 ? wide : undefined), 0, COLS);

    expect(links.map(link => [link.start, link.end])).toEqual([[at(4, 1), at(11, 1)]]);
  });
});

describe('mergeJoinedLinks', () => {
  const own = 'src/lib/terminalFileLinks.ts';
  const rows = [row(`● ${'Zmienilem plik'.padEnd(COLS - 2 - own.length)}${own}`), row('  i dodalem testy.')];
  const { links, joined } = scan(rows, 0);

  it('keeps the row links when the joined path does not exist', () => {
    expect(mergeJoinedLinks(links, joined, [false])).toEqual(links);
  });

  it('replaces overlapping row links with a joined path that exists', () => {
    expect(mergeJoinedLinks(links, joined, [true])).toEqual(joined);
  });

  it('uses a path broken inside itself even when the file is gone', () => {
    const head = '/tmp/claude-1000/-home-u-demo/e5155ada/scratchpad';
    const rows = [row(`${'  Zrzut w '.padEnd(COLS - head.length)}${head}`), row('  /discount-card-column.png. Wypchnac?')];
    const broken = scan(rows, 1);

    expect(mergeJoinedLinks(broken.links, broken.joined, [])).toEqual(broken.joined);
  });
});

describe('fileLinkAction', () => {
  it('previews images, also with a line number', () => {
    expect(fileLinkAction('/tmp/abeoncode-images/c1d27a43.png')).toBe('preview');
    expect(fileLinkAction('assets/Logo.JPEG')).toBe('preview');
    expect(fileLinkAction('shot.webp', 3)).toBe('preview');
    expect(fileLinkAction('icons/a.svg')).toBe('preview');
    expect(fileLinkAction('anim.gif')).toBe('preview');
  });

  it('previews Markdown without a line number', () => {
    expect(fileLinkAction('docs/spec.md')).toBe('preview');
    expect(fileLinkAction('README.markdown')).toBe('preview');
    expect(fileLinkAction('page.MDX')).toBe('preview');
  });

  it('sends Markdown with a line number to the editor', () => {
    expect(fileLinkAction('docs/spec.md', 42)).toBe('editor');
  });

  it('opens PDF in the system viewer', () => {
    expect(fileLinkAction('~/Downloads/Spec.PDF')).toBe('system');
  });

  it('sends everything else to the editor', () => {
    expect(fileLinkAction('src/main.ts', 10)).toBe('editor');
    expect(fileLinkAction('config.json')).toBe('editor');
    expect(fileLinkAction('notes.txt')).toBe('editor');
    expect(fileLinkAction('image.png.ts')).toBe('editor');
  });
});
