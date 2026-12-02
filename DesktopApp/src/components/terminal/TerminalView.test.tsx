import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act, render, screen, fireEvent } from '@testing-library/react';
import type { ILink, ILinkProvider } from '@xterm/xterm';

const probe = vi.hoisted(() => ({
  exits: [] as Array<(code: number) => void>,
  focusCalls: 0,
  writes: [] as Uint8Array[],
  sinks: [] as Array<(bytes: Uint8Array) => void>,
  spawned: 0,
  selection: '',
  selectionCbs: [] as Array<() => void>,
  keyHandlers: [] as Array<(e: KeyboardEvent) => boolean>,
  openedContainers: [] as HTMLElement[],
  terminals: [] as Array<{ options: Record<string, any> }>,
  fit: vi.fn(),
  fontFamilies: [] as string[],
  linkProviders: [] as ILinkProvider[],
  lines: [] as Array<string | { text: string; wrapped: boolean }>,
}));

vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    cols = 80;
    rows = 24;
    options: Record<string, any>;
    constructor(options: Record<string, unknown> = {}) {
      const store = { ...options };
      this.options = store;
      Object.defineProperty(store, 'fontFamily', {
        enumerable: true,
        get: () => store.__fontFamily,
        set: (value: string) => { store.__fontFamily = value; probe.fontFamilies.push(value); },
      });
      Object.defineProperty(store, '__fontFamily', { value: options.fontFamily, writable: true, enumerable: false });
      probe.terminals.push(this);
    }
    buffer = {
      active: {
        getLine: (index: number) => {
          const entry = probe.lines[index];
          if (entry === undefined) return null;
          const { text, wrapped } = typeof entry === 'string' ? { text: entry, wrapped: false } : entry;
          return {
            length: 80,
            isWrapped: wrapped,
            getCell: (x: number) => ({ getChars: () => text[x] ?? '', getWidth: () => 1 }),
          };
        },
      },
    };
    loadAddon() {}
    open(container: HTMLElement) { probe.openedContainers.push(container); }
    attachCustomKeyEventHandler(cb: (e: KeyboardEvent) => boolean) { probe.keyHandlers.push(cb); }
    registerLinkProvider(provider: ILinkProvider) { probe.linkProviders.push(provider); }
    getSelection() { return probe.selection; }
    onSelectionChange(cb: () => void) { probe.selectionCbs.push(cb); return { dispose() {} }; }
    reset() {}
    focus() { probe.focusCalls += 1; }
    write(bytes: Uint8Array) { probe.writes.push(bytes); }
    onData() { return { dispose() {} }; }
    onResize() { return { dispose() {} }; }
  },
}));
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class { fit() { probe.fit(); } } }));
vi.mock('@xterm/addon-web-links', () => ({ WebLinksAddon: class {} }));
vi.mock('sonner', () => ({ toast: { error: vi.fn() } }));
vi.mock('@tauri-apps/plugin-opener', () => ({ openUrl: vi.fn() }));
vi.mock('../../lib/tauri', () => ({
  tauri: {
    spawnPty: vi.fn(async () => `pty-${++probe.spawned}`),
    onPtyOutput: vi.fn(async (_id: string, cb: (bytes: Uint8Array) => void) => {
      probe.sinks.push(cb);
      return () => {};
    }),
    onPtyExit: vi.fn(async (_id: string, cb: (code: number) => void) => {
      probe.exits.push(cb);
      return () => {};
    }),
    ptyAttach: vi.fn(async () => {}),
    ptyKill: vi.fn(async () => {}),
    ptyWrite: vi.fn(async () => {}),
    ptyResize: vi.fn(async () => {}),
    writeClipboardText: vi.fn(async () => {}),
    readClipboardText: vi.fn(async () => null),
    readClipboardImage: vi.fn(async () => null),
    getAllSettings: vi.fn(async () => ({})),
    setSetting: vi.fn(async () => {}),
    detectDefaultShell: vi.fn(async () => ''),
    takePendingOpenPaths: vi.fn(async () => []),
    openInEditor: vi.fn(async () => {}),
    openFileInSystemViewer: vi.fn(async () => {}),
    fileLinkExists: vi.fn(async () => true),
    readPreviewFile: vi.fn(async () => ({
      kind: 'image', data_url: 'data:image/png;base64,AAAA', version: '1-4', size: 4,
      path: '/tmp/abeoncode-images/c1d27a43.png', project_path: null,
    })),
  },
}));

// jsdom reports every element as 0x0; the visible-change effect bails out on that.
Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { configurable: true, get: () => 600 });
Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, get: () => 400 });
vi.stubGlobal('ResizeObserver', class {
  observe() {}
  unobserve() {}
  disconnect() {}
});

import { useStore } from '../../store';
import { TerminalView } from './TerminalView';
import { tauri } from '../../lib/tauri';
import { toast } from 'sonner';
import { supervisorProcess } from '../../lib/supervisorProcess';

function Panes({ focused }: { focused: 'left' | 'right' }) {
  return (
    <>
      <TerminalView projectId={1} kind="agent" sessionId="left" visible focused={focused === 'left'} />
      <TerminalView projectId={1} kind="agent" sessionId="right" visible focused={focused === 'right'} />
    </>
  );
}

describe('TerminalView focus', () => {
  beforeEach(() => {
    probe.exits = [];
    probe.focusCalls = 0;
    probe.writes = [];
    probe.sinks = [];
    probe.spawned = 0;
    probe.openedContainers = [];
    useStore.setState({
      projects: [{ id: 1, name: 'P', path: '/p' }] as never,
      activeAgentPtyId: null,
    });
  });

  it('claims the active agent PTY when it is visible and focused', async () => {
    await act(async () => { render(<TerminalView projectId={1} kind="agent" sessionId="s1" visible focused />); });

    expect(useStore.getState().activeAgentPtyId).toBe('pty-1');
    expect(probe.focusCalls).toBeGreaterThan(0);
  });

  it('never claims the active agent PTY while its pane is unfocused', async () => {
    await act(async () => {
      render(<TerminalView projectId={1} kind="agent" sessionId="s1" visible focused={false} />);
    });

    expect(useStore.getState().activeAgentPtyId).toBeNull();
    expect(probe.focusCalls).toBe(0);
  });

  it('hands the active agent PTY over when focus moves to another visible terminal', async () => {
    let view!: ReturnType<typeof render>;
    await act(async () => { view = render(<Panes focused="left" />); });
    expect(useStore.getState().activeAgentPtyId).toBe('pty-1');

    await act(async () => { view.rerender(<Panes focused="right" />); });

    expect(useStore.getState().activeAgentPtyId).toBe('pty-2');
  });

  it('flushes output buffered while hidden even when the pane stays unfocused', async () => {
    let view!: ReturnType<typeof render>;
    await act(async () => {
      view = render(<TerminalView projectId={1} kind="agent" sessionId="s1" visible={false} focused={false} />);
    });
    act(() => { probe.sinks[0](new Uint8Array([104, 105])); });
    expect(probe.writes).toHaveLength(0);

    await act(async () => {
      view.rerender(<TerminalView projectId={1} kind="agent" sessionId="s1" visible focused={false} />);
    });

    expect(probe.writes).toEqual([new Uint8Array([104, 105])]);
    expect(probe.focusCalls).toBe(0);
  });

  it('keeps terminal padding outside the element measured by FitAddon', async () => {
    await act(async () => { render(<TerminalView projectId={1} kind="agent" sessionId="s1" visible focused />); });

    const container = probe.openedContainers[0];
    expect(container).toHaveClass('h-full', 'w-full');
    expect(container).not.toHaveClass('p-4', 'pb-6');
    expect(container.parentElement).toHaveClass('h-full', 'w-full', 'p-4', 'pb-6');
  });

  it('passes the selected model to a fresh OpenCode process', async () => {
    const { tauri } = await import('../../lib/tauri');
    useStore.setState({ opencodeModelId: 'openai/gpt-5.6-sol' });

    await act(async () => {
      render(
        <TerminalView
          projectId={1}
          kind="agent"
          provider="opencode"
          sessionId="new-opencode"
          fresh
          visible
          focused
        />,
      );
    });

    expect(tauri.spawnPty).toHaveBeenCalledWith(
      1,
      expect.objectContaining({
        kind: 'agent',
        provider: 'opencode',
        model: 'openai/gpt-5.6-sol',
        fresh: true,
      }),
      80,
      24,
    );
  });

  it('keeps the active agent PTY while another element holds the keyboard', async () => {
    await act(async () => {
      render(<TerminalView projectId={1} kind="agent" sessionId="s1" visible focused takeFocus={false} />);
    });
    expect(useStore.getState().activeAgentPtyId).toBe('pty-1');
    expect(probe.focusCalls).toBe(0);
  });

  it('takes the keyboard back when takeFocus turns on', async () => {
    let view!: ReturnType<typeof render>;
    await act(async () => {
      view = render(<TerminalView projectId={1} kind="agent" sessionId="s1" visible focused takeFocus={false} />);
    });
    await act(async () => {
      view.rerender(<TerminalView projectId={1} kind="agent" sessionId="s1" visible focused takeFocus />);
    });
    expect(probe.focusCalls).toBeGreaterThan(0);
  });

  it('refocuses a keyboard-claiming terminal when the focus token changes', async () => {
    let view!: ReturnType<typeof render>;
    await act(async () => {
      view = render(<TerminalView projectId={1} kind="shell" visible focused takeFocus focusToken={0} />);
    });
    const before = probe.focusCalls;
    await act(async () => {
      view.rerender(<TerminalView projectId={1} kind="shell" visible focused takeFocus focusToken={1} />);
    });
    expect(probe.focusCalls).toBeGreaterThan(before);
    expect(probe.spawned).toBe(1);
  });

  it('reports the PTY exit to the latest onExit without respawning', async () => {
    const first = vi.fn();
    const second = vi.fn();
    let view!: ReturnType<typeof render>;
    await act(async () => { view = render(<TerminalView projectId={1} kind="shell" visible onExit={first} />); });
    await act(async () => { view.rerender(<TerminalView projectId={1} kind="shell" visible onExit={second} />); });
    act(() => { probe.exits[0](0); });
    expect(probe.spawned).toBe(1);
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledWith(0);
  });
});

describe('TerminalView PTY output delivery', () => {
  const deferListener = <T,>(mock: typeof tauri.onPtyOutput | typeof tauri.onPtyExit, sinks: T[]) => {
    let resolveListen!: (off: () => void) => void;
    vi.mocked(mock).mockImplementationOnce(((_id: string, cb: T) => {
      sinks.push(cb);
      return new Promise<() => void>(resolve => { resolveListen = resolve; });
    }) as never);
    return () => resolveListen(() => {});
  };

  beforeEach(() => {
    probe.sinks = [];
    probe.exits = [];
    probe.spawned = 0;
    vi.mocked(tauri.ptyAttach).mockClear();
    useStore.setState({ projects: [{ id: 1, name: 'P', path: '/p' }] as never });
  });

  it.each(['agent', 'shell'] as const)('attaches a %s PTY only once its output and exit listeners are registered', async (kind) => {
    const resolveOutput = deferListener(tauri.onPtyOutput, probe.sinks);
    const resolveExit = deferListener(tauri.onPtyExit, probe.exits);

    await act(async () => { render(<TerminalView projectId={1} kind={kind} sessionId="s1" visible focused />); });
    expect(tauri.ptyAttach).not.toHaveBeenCalled();

    await act(async () => { resolveOutput(); });
    expect(tauri.ptyAttach).not.toHaveBeenCalled();

    await act(async () => { resolveExit(); });
    expect(tauri.ptyAttach).toHaveBeenCalledTimes(1);
    expect(tauri.ptyAttach).toHaveBeenCalledWith('pty-1');
  });

  it('never attaches a PTY whose view unmounted while it was still registering listeners', async () => {
    const resolveOutput = deferListener(tauri.onPtyOutput, probe.sinks);
    let view!: ReturnType<typeof render>;
    await act(async () => { view = render(<TerminalView projectId={1} kind="shell" visible focused />); });

    view.unmount();
    await act(async () => { resolveOutput(); });

    expect(tauri.ptyAttach).not.toHaveBeenCalled();
  });
});

describe('TerminalView appearance', () => {
  beforeEach(() => {
    probe.terminals = [];
    probe.openedContainers = [];
    probe.fit.mockClear();
    probe.fontFamilies = [];
    probe.spawned = 0;
    useStore.getState().resetTerminalAppearance();
    useStore.setState({ projects: [{ id: 1, name: 'P', path: '/p' }] as never });
  });

  it('uses the Grafit palette and the default font by default', async () => {
    await act(async () => { render(<TerminalView projectId={1} kind="shell" visible focused />); });

    const options = probe.terminals[0].options;
    expect(options.theme.background).toBe('#0F1012');
    expect(options.fontSize).toBe(13);
    expect(options.lineHeight).toBe(1.65);
    expect(options.cursorStyle).toBe('block');
  });

  it('applies appearance changes to an open terminal and refits', async () => {
    await act(async () => { render(<TerminalView projectId={1} kind="shell" visible focused />); });
    const options = probe.terminals[0].options;

    const fitsBefore = probe.fit.mock.calls.length;
    act(() => { useStore.getState().setTerminalFontSize(16); });
    expect(options.fontSize).toBe(16);
    expect(probe.fit.mock.calls.length).toBeGreaterThan(fitsBefore);

    act(() => { useStore.getState().setTerminalCursorStyle('bar'); });
    expect(options.cursorStyle).toBe('bar');

    act(() => { useStore.getState().setTerminalPaletteId('legacy'); });
    expect(options.theme.background).toBe('#1a1917');
    expect(probe.spawned).toBe(1);
  });

  it('opens and spawns before the font loads, then refits once it resolves', async () => {
    let resolveLoad!: () => void;
    const load = vi.fn(() => new Promise<void>(resolve => { resolveLoad = resolve; }));
    Object.defineProperty(document, 'fonts', { configurable: true, value: { load } });
    try {
      await act(async () => { render(<TerminalView projectId={1} kind="shell" visible focused />); });
      expect(probe.openedContainers).toHaveLength(1);
      expect(probe.spawned).toBe(1);
      expect(load).toHaveBeenCalledWith("13px 'Geist Mono', ui-monospace, monospace");

      const fitsBefore = probe.fit.mock.calls.length;
      await act(async () => { resolveLoad(); });
      expect(probe.fit.mock.calls.length).toBeGreaterThan(fitsBefore);
    } finally {
      Reflect.deleteProperty(document, 'fonts');
    }
  });

  it('forces a re-measure by toggling through the fallback stack once the font loads', async () => {
    let resolveLoad!: () => void;
    const load = vi.fn(() => new Promise<void>(resolve => { resolveLoad = resolve; }));
    Object.defineProperty(document, 'fonts', { configurable: true, value: { load } });
    try {
      await act(async () => { render(<TerminalView projectId={1} kind="shell" visible focused />); });
      probe.fontFamilies = [];
      const fitsBefore = probe.fit.mock.calls.length;

      await act(async () => { resolveLoad(); });

      expect(probe.fontFamilies).toEqual(['ui-monospace, monospace', "'Geist Mono', ui-monospace, monospace"]);
      expect(probe.fit.mock.calls.length).toBeGreaterThan(fitsBefore);
    } finally {
      Reflect.deleteProperty(document, 'fonts');
    }
  });

  it('skips the toggle when the system font is configured', async () => {
    let resolveLoad!: () => void;
    const load = vi.fn(() => new Promise<void>(resolve => { resolveLoad = resolve; }));
    Object.defineProperty(document, 'fonts', { configurable: true, value: { load } });
    try {
      useStore.getState().setTerminalFontId('system');
      await act(async () => { render(<TerminalView projectId={1} kind="shell" visible focused />); });
      probe.fontFamilies = [];

      await act(async () => { resolveLoad(); });

      expect(probe.fontFamilies).toEqual(['ui-monospace, monospace']);
    } finally {
      Reflect.deleteProperty(document, 'fonts');
    }
  });

  describe('PTY size sync after spawn', () => {
    const stubFonts = () => {
      let resolveLoad!: () => void;
      const load = vi.fn(() => new Promise<void>(resolve => { resolveLoad = resolve; }));
      Object.defineProperty(document, 'fonts', { configurable: true, value: { load } });
      return () => resolveLoad();
    };
    const deferSpawn = () => {
      let resolveSpawn!: (id: string) => void;
      vi.mocked(tauri.spawnPty).mockImplementationOnce(() => new Promise<string>(resolve => { resolveSpawn = resolve; }));
      return (id: string) => resolveSpawn(id);
    };

    beforeEach(() => {
      vi.mocked(tauri.ptyResize).mockClear();
      probe.fit.mockReset();
    });

    afterEach(() => { probe.fit.mockReset(); });

    it('sends the new size when the font refit changed it before the PTY listened', async () => {
      const resolveLoad = stubFonts();
      const resolveSpawn = deferSpawn();
      try {
        await act(async () => { render(<TerminalView projectId={1} kind="shell" visible focused />); });
        const term = probe.terminals[0] as unknown as { cols: number; rows: number };
        probe.fit.mockImplementation(() => { term.cols = 100; term.rows = 30; });

        await act(async () => { resolveLoad(); });
        expect(term.cols).toBe(100);
        await act(async () => { resolveSpawn('pty-late'); });

        expect(tauri.spawnPty).toHaveBeenCalledWith(1, expect.anything(), 80, 24);
        expect(tauri.ptyResize).toHaveBeenCalledWith('pty-late', 100, 30);
      } finally {
        Reflect.deleteProperty(document, 'fonts');
      }
    });

    it('sends no extra resize when the size did not change', async () => {
      const resolveLoad = stubFonts();
      const resolveSpawn = deferSpawn();
      try {
        await act(async () => { render(<TerminalView projectId={1} kind="shell" visible focused />); });
        await act(async () => { resolveLoad(); });
        await act(async () => { resolveSpawn('pty-same'); });

        expect(tauri.ptyResize).not.toHaveBeenCalled();
      } finally {
        Reflect.deleteProperty(document, 'fonts');
      }
    });
  });

  it('paints the padding with the terminal background', async () => {
    await act(async () => { render(<TerminalView projectId={1} kind="shell" visible focused />); });

    const wrapper = probe.openedContainers[0].parentElement!;
    expect(wrapper.style.backgroundColor).toBe('rgb(15, 16, 18)');
    act(() => { useStore.getState().setTerminalPaletteId('legacy'); });
    expect(wrapper.style.backgroundColor).toBe('rgb(26, 25, 23)');
  });
});

describe('TerminalView clipboard copy', () => {
  beforeEach(() => {
    probe.selection = '';
    probe.selectionCbs = [];
    probe.keyHandlers = [];
    probe.spawned = 0;
    vi.clearAllMocks();
    useStore.setState({ projects: [{ id: 1, name: 'P', path: '/p' }] as never });
  });

  it('copies the selection to the clipboard on Ctrl+Shift+C', async () => {
    const { tauri } = await import('../../lib/tauri');
    await act(async () => { render(<TerminalView projectId={1} kind="shell" visible focused />); });

    probe.selection = 'copied via shortcut';
    const handled = probe.keyHandlers.map(h =>
      h({ type: 'keydown', ctrlKey: true, shiftKey: true, key: 'C' } as KeyboardEvent)
    );

    expect(tauri.writeClipboardText).toHaveBeenCalledWith('copied via shortcut');
    expect(handled).toContain(false);
  });

  it('copies to the clipboard shortly after a selection settles', async () => {
    const { tauri } = await import('../../lib/tauri');
    await act(async () => { render(<TerminalView projectId={1} kind="shell" visible focused />); });

    probe.selection = 'hello world';
    await act(async () => {
      probe.selectionCbs.forEach(cb => cb());
      await new Promise(r => setTimeout(r, 160));
    });

    expect(tauri.writeClipboardText).toHaveBeenCalledWith('hello world');
  });

  it('coalesces rapid selection changes into a single clipboard write', async () => {
    const { tauri } = await import('../../lib/tauri');
    await act(async () => { render(<TerminalView projectId={1} kind="shell" visible focused />); });

    await act(async () => {
      probe.selection = 'partial';
      probe.selectionCbs.forEach(cb => cb());
      probe.selection = 'partial selection final';
      probe.selectionCbs.forEach(cb => cb());
      await new Promise(r => setTimeout(r, 160));
    });

    expect(tauri.writeClipboardText).toHaveBeenCalledTimes(1);
    expect(tauri.writeClipboardText).toHaveBeenCalledWith('partial selection final');
  });

  it('does not write to the clipboard when the selection is cleared', async () => {
    const { tauri } = await import('../../lib/tauri');
    await act(async () => { render(<TerminalView projectId={1} kind="shell" visible focused />); });

    probe.selection = '';
    await act(async () => {
      probe.selectionCbs.forEach(cb => cb());
      await new Promise(r => setTimeout(r, 160));
    });

    expect(tauri.writeClipboardText).not.toHaveBeenCalled();
  });
});

describe('TerminalView initial prompt', () => {
  beforeEach(() => {
    vi.mocked(tauri.spawnPty).mockClear();
    useStore.setState({
      tabs: [{
        kind: 'session', id: 'session:s1', projectId: 1, sessionId: 's1', title: 'T',
        mode: 'terminal', fresh: true, provider: 'claude', initialPrompt: 'Do X',
      }],
    });
  });

  const view = () => (
    <TerminalView projectId={1} kind="agent" provider="claude" sessionId="s1" fresh tabId="session:s1" visible focused />
  );

  it('passes initial_prompt on the first spawn and consumes it', async () => {
    await act(async () => { render(view()); });
    const kind = vi.mocked(tauri.spawnPty).mock.calls[0][1];
    expect(kind).toMatchObject({ kind: 'agent', provider: 'claude', fresh: true, initial_prompt: 'Do X' });
    const tab = useStore.getState().tabs[0];
    expect(tab.kind === 'session' && tab.initialPrompt).toBeFalsy();
  });

  it('does not resend after remount', async () => {
    let r!: ReturnType<typeof render>;
    await act(async () => { r = render(view()); });
    await act(async () => { r.unmount(); });
    await act(async () => { render(view()); });
    const calls = vi.mocked(tauri.spawnPty).mock.calls;
    expect(calls.length).toBe(2);
    expect(calls[1][1]).not.toHaveProperty('initial_prompt');
  });

  it('omits initial_prompt when the tab has none', async () => {
    useStore.setState({
      tabs: [{ kind: 'session', id: 'session:s1', projectId: 1, sessionId: 's1', title: 'T', mode: 'terminal', fresh: true, provider: 'claude' }],
    });
    await act(async () => { render(view()); });
    expect(vi.mocked(tauri.spawnPty).mock.calls[0][1]).not.toHaveProperty('initial_prompt');
  });

  it('names the project path in the toast when a prompted spawn fails', async () => {
    vi.mocked(toast.error).mockClear();
    useStore.setState({ projects: [{ id: 1, name: 'P', path: '/home/x/proj' }] as never });
    vi.mocked(tauri.spawnPty).mockRejectedValueOnce(new Error('boom'));
    await act(async () => { render(view()); });
    expect(toast.error).toHaveBeenCalledTimes(1);
    expect(vi.mocked(toast.error).mock.calls[0][0]).toContain('/home/x/proj');
  });

  it('does not toast when an unprompted spawn fails', async () => {
    vi.mocked(toast.error).mockClear();
    useStore.setState({
      projects: [{ id: 1, name: 'P', path: '/home/x/proj' }] as never,
      tabs: [{ kind: 'session', id: 'session:s1', projectId: 1, sessionId: 's1', title: 'T', mode: 'terminal', fresh: true, provider: 'claude' }],
    });
    vi.mocked(tauri.spawnPty).mockRejectedValueOnce(new Error('boom'));
    await act(async () => { render(view()); });
    expect(toast.error).not.toHaveBeenCalled();
  });
});

describe('TerminalView supervisor kind', () => {
  beforeEach(() => {
    probe.writes = [];
    probe.sinks = [];
    probe.exits = [];
    probe.spawned = 0;
    probe.openedContainers = [];
    supervisorProcess.reset();
    vi.mocked(tauri.spawnPty).mockClear();
    vi.mocked(tauri.ptyKill).mockClear();
    vi.mocked(tauri.ptyResize).mockClear();
    vi.mocked(tauri.onPtyOutput).mockClear();
    useStore.setState({ projects: [], activeAgentPtyId: null });
  });

  const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });

  it('never spawns a pty', async () => {
    await act(async () => { render(<TerminalView kind="supervisor" ptyId="sup-1" />); });
    expect(tauri.spawnPty).not.toHaveBeenCalled();
  });

  it('never kills the pty on unmount', async () => {
    let view!: ReturnType<typeof render>;
    await act(async () => { view = render(<TerminalView kind="supervisor" ptyId="sup-1" />); });
    await flush();
    view.unmount();
    expect(tauri.ptyKill).not.toHaveBeenCalled();
  });

  it('never claims the active agent pty', async () => {
    await act(async () => { render(<TerminalView kind="supervisor" ptyId="sup-1" visible focused />); });
    await flush();
    expect(useStore.getState().activeAgentPtyId).toBeNull();
  });

  it('replays bytes buffered before mount into the terminal', async () => {
    supervisorProcess.track('sup-1');
    await flush();
    act(() => { probe.sinks[0](new Uint8Array([1, 2, 3])); });
    expect(probe.writes).toHaveLength(0);

    await act(async () => { render(<TerminalView kind="supervisor" ptyId="sup-1" />); });

    expect(probe.writes).toEqual([new Uint8Array([1, 2, 3])]);
    expect(tauri.ptyResize).toHaveBeenCalledWith('sup-1', 80, 24);
  });

  it('stops delivering after unmount', async () => {
    let view!: ReturnType<typeof render>;
    await act(async () => { view = render(<TerminalView kind="supervisor" ptyId="sup-1" />); });
    await flush();
    view.unmount();
    act(() => { probe.sinks[0](new Uint8Array([9])); });
    expect(probe.writes).toHaveLength(0);
  });

  it('reattaches to the new pty when ptyId changes', async () => {
    let view!: ReturnType<typeof render>;
    await act(async () => { view = render(<TerminalView kind="supervisor" ptyId="sup-1" />); });
    await flush();
    await act(async () => { view.rerender(<TerminalView kind="supervisor" ptyId="sup-2" />); });
    await flush();

    expect(vi.mocked(tauri.onPtyOutput).mock.calls.map(c => c[0])).toEqual(['sup-1', 'sup-2']);
    expect(tauri.ptyResize).toHaveBeenLastCalledWith('sup-2', 80, 24);
    act(() => { probe.sinks[1](new Uint8Array([5])); });
    expect(probe.writes).toEqual([new Uint8Array([5])]);
    expect(tauri.ptyKill).not.toHaveBeenCalled();
  });
});

describe('TerminalView file links', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    probe.linkProviders = [];
    probe.lines = [];
    probe.focusCalls = 0;
    probe.spawned = 0;
    useStore.setState({ projects: [{ id: 1, name: 'P', path: '/p' }] as never, activeAgentPtyId: null });
  });

  const linksOn = (text: string): ILink[] => {
    probe.lines = [text];
    let links: ILink[] = [];
    probe.linkProviders[0].provideLinks(1, found => { links = found ?? []; });
    return links;
  };

  const ctrlClick = (link: ILink) => act(() => { link.activate({ ctrlKey: true } as MouseEvent, link.text); });

  it('previews a pasted image in the app', async () => {
    await act(async () => { render(<TerminalView projectId={1} kind="agent" sessionId="s1" visible focused />); });
    const [link] = linksOn('[Image] /tmp/abeoncode-images/c1d27a43.png');

    ctrlClick(link);

    expect(await screen.findByRole('dialog', { name: 'c1d27a43.png' })).toBeTruthy();
    expect(tauri.readPreviewFile).toHaveBeenCalledWith(1, '/tmp/abeoncode-images/c1d27a43.png');
    expect(tauri.openInEditor).not.toHaveBeenCalled();
  });

  it('ignores a click without the modifier', async () => {
    await act(async () => { render(<TerminalView projectId={1} kind="agent" sessionId="s1" visible focused />); });
    const [link] = linksOn('see docs/spec.md');

    act(() => { link.activate({ ctrlKey: false } as MouseEvent, link.text); });

    expect(screen.queryByRole('dialog')).toBeNull();
    expect(tauri.readPreviewFile).not.toHaveBeenCalled();
  });

  it('keeps sending code locations to the editor', async () => {
    await act(async () => { render(<TerminalView projectId={1} kind="agent" sessionId="s1" visible focused />); });
    const [link] = linksOn('error at src/main.ts:10:2');

    ctrlClick(link);

    expect(tauri.openInEditor).toHaveBeenCalledWith('/p', 'src/main.ts', 10, 2);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('opens a PDF in the system viewer', async () => {
    await act(async () => { render(<TerminalView projectId={1} kind="agent" sessionId="s1" visible focused />); });
    const [link] = linksOn('saved docs/brief.pdf');

    ctrlClick(link);

    expect(tauri.openFileInSystemViewer).toHaveBeenCalledWith(1, 'docs/brief.pdf');
  });

  const IMAGE = '/tmp/abeoncode-images/c1d27a43-abcd-433b-8d59-6ff2b753bfaa.png';

  const linksOnRow = (lines: string[], lineNumber: number): Promise<ILink[]> => {
    probe.lines = lines;
    return new Promise(resolve => {
      probe.linkProviders[0].provideLinks(lineNumber, found => resolve(found ?? []));
    });
  };

  it('opens a path Claude broke inside it without asking the disk', async () => {
    await act(async () => { render(<TerminalView projectId={1} kind="agent" sessionId="s1" visible focused />); });
    const lines = [`● Obrazek z sesji zapisany jest w pliku ${IMAGE.slice(0, 40)}`, `  ${IMAGE.slice(40)} gotowe`];

    const [link] = await linksOnRow(lines, 2);
    ctrlClick(link);

    expect(await screen.findByRole('dialog', { name: 'c1d27a43.png' })).toBeTruthy();
    expect(tauri.readPreviewFile).toHaveBeenCalledWith(1, IMAGE);
    expect(tauri.fileLinkExists).not.toHaveBeenCalled();
    expect(link.range).toEqual({ start: { x: 41, y: 1 }, end: { x: 24, y: 2 } });
  });

  it('asks the disk when the first part already looks like a whole path', async () => {
    await act(async () => { render(<TerminalView projectId={1} kind="agent" sessionId="s1" visible focused />); });
    const lines = [`● Obrazek zapisany: ${IMAGE.slice(0, 60)}`, `  ${IMAGE.slice(60)} gotowe`];

    const [link] = await linksOnRow(lines, 1);
    ctrlClick(link);

    expect(tauri.fileLinkExists).toHaveBeenCalledWith(1, IMAGE);
    expect(tauri.readPreviewFile).toHaveBeenCalledWith(1, IMAGE);
    expect(link.range).toEqual({ start: { x: 21, y: 1 }, end: { x: 4, y: 2 } });
  });

  it('keeps the link of the row when the joined path does not exist', async () => {
    vi.mocked(tauri.fileLinkExists).mockResolvedValueOnce(false);
    await act(async () => { render(<TerminalView projectId={1} kind="agent" sessionId="s1" visible focused />); });
    const own = 'src/lib/terminalFileLinks.ts';
    const lines = [`● ${'Zmienilem plik'.padEnd(80 - 2 - own.length)}${own}`, '  i dodalem testy.'];

    const links = await linksOnRow(lines, 1);
    ctrlClick(links[0]);

    expect(links).toHaveLength(1);
    expect(tauri.openInEditor).toHaveBeenCalledWith('/p', own, undefined, undefined);
  });

  it('gives the keyboard back to the terminal when the preview closes', async () => {
    await act(async () => { render(<TerminalView projectId={1} kind="agent" sessionId="s1" visible focused />); });
    const [link] = linksOn('/tmp/abeoncode-images/c1d27a43.png');
    ctrlClick(link);
    await screen.findByRole('dialog');
    const before = probe.focusCalls;

    fireEvent.keyDown(document, { key: 'Escape' });

    expect(screen.queryByRole('dialog')).toBeNull();
    expect(probe.focusCalls).toBe(before + 1);
  });
});
