import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import type { SessionMeta } from '../../types';
import { useStore } from '../../store';
import { tauri } from '../../lib/tauri';
import { SmartActions, resetSmartActionsCache } from './SmartActions';

Element.prototype.scrollIntoView = vi.fn();

const PLACEHOLDER = 'Szukaj sesji lub projektu…';
const listAllSessions = vi.spyOn(tauri, 'listAllSessions');
const openSessionTab = vi.fn();
const openNewSessionTab = vi.fn();
const openTerminal = vi.fn();

function session(id: string, projectId: number, title: string, lastModified: number): SessionMeta {
  return {
    id, projectId, title, lastModified,
    messageCount: 1, createdAt: null, gitBranch: null, cwd: null,
    activity: 'idle', provider: 'claude', runningAgents: 0, totalAgents: 0,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function pressShortcut() {
  fireEvent.keyDown(document.body, { key: 'p', ctrlKey: true });
}

async function openLoaded(sessions: SessionMeta[]) {
  listAllSessions.mockResolvedValueOnce(sessions);
  render(<SmartActions />);
  pressShortcut();
  await act(async () => {});
  return screen.getByPlaceholderText(PLACEHOLDER);
}

function type(input: HTMLElement, value: string) {
  fireEvent.change(input, { target: { value } });
}

beforeEach(() => {
  vi.clearAllMocks();
  listAllSessions.mockReset();
  resetSmartActionsCache();
  useStore.setState({
    projects: [
      { id: 1, name: 'alpha', path: '/p/alpha' },
      { id: 2, name: 'beta', path: '/p/beta' },
    ] as never,
    sortMode: 'alpha',
    shortcutOverrides: {},
    settingsOpen: false,
    enabledProviders: ['claude'],
    openSessionTab,
    openNewSessionTab,
    openTerminal,
  });
});

describe('SmartActions', () => {
  it('renders nothing until the shortcut is pressed', () => {
    render(<SmartActions />);
    expect(screen.queryByPlaceholderText(PLACEHOLDER)).toBeNull();
  });

  it('opens with the input focused and closes on a second shortcut press', async () => {
    const input = await openLoaded([]);
    expect(input).toHaveFocus();
    pressShortcut();
    expect(screen.queryByPlaceholderText(PLACEHOLDER)).toBeNull();
  });

  it('stays closed while the settings view is open', () => {
    useStore.setState({ settingsOpen: true });
    render(<SmartActions />);
    pressShortcut();
    expect(screen.queryByPlaceholderText(PLACEHOLDER)).toBeNull();
    expect(listAllSessions).not.toHaveBeenCalled();
  });

  it('stays closed while a modal dialog is open', () => {
    const modal = document.createElement('div');
    modal.setAttribute('aria-modal', 'true');
    document.body.appendChild(modal);
    render(<SmartActions />);
    pressShortcut();
    modal.remove();
    expect(screen.queryByPlaceholderText(PLACEHOLDER)).toBeNull();
    expect(listAllSessions).not.toHaveBeenCalled();
  });

  it('gives the keyboard back to the previously focused element when dismissed', async () => {
    const before = document.createElement('button');
    document.body.appendChild(before);
    before.focus();
    const input = await openLoaded([]);
    expect(input).toHaveFocus();
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(before).toHaveFocus();
    before.remove();
  });

  it('offers a new session before the sessions have loaded', () => {
    listAllSessions.mockReturnValueOnce(deferred<SessionMeta[]>().promise);
    render(<SmartActions />);
    pressShortcut();
    expect(screen.getByText('Wczytywanie sesji…')).toBeInTheDocument();
    type(screen.getByPlaceholderText(PLACEHOLDER), 'alpha');
    expect(screen.getByText('+ Nowa sesja')).toBeInTheDocument();
  });

  it('lists recent sessions for an empty query and opens one on Enter', async () => {
    const input = await openLoaded([session('s1', 1, 'Fix login', 100)]);
    expect(screen.getByText('Fix login')).toBeInTheDocument();
    expect(screen.queryByText('Wczytywanie sesji…')).toBeNull();
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(openSessionTab).toHaveBeenCalledWith(1, 's1', 'Fix login', 'claude');
    expect(screen.queryByPlaceholderText(PLACEHOLDER)).toBeNull();
  });

  it('starts a new session in a project matched by name', async () => {
    const input = await openLoaded([]);
    type(input, 'alpha');
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(openNewSessionTab).toHaveBeenCalledWith(1);
    expect(openTerminal).not.toHaveBeenCalled();
  });

  it('opens a terminal with Ctrl+Enter on a new-session row', async () => {
    const input = await openLoaded([]);
    type(input, 'alpha');
    fireEvent.keyDown(input, { key: 'Enter', ctrlKey: true });
    expect(openTerminal).toHaveBeenCalledWith(1, { toggle: false });
    expect(openNewSessionTab).not.toHaveBeenCalled();
  });

  it('opens the session with Ctrl+Enter on a session row', async () => {
    const input = await openLoaded([session('s1', 1, 'Fix login', 100)]);
    fireEvent.keyDown(input, { key: 'Enter', ctrlKey: true });
    expect(openSessionTab).toHaveBeenCalledWith(1, 's1', 'Fix login', 'claude');
    expect(openTerminal).not.toHaveBeenCalled();
  });

  it('moves the selection with the arrow keys', async () => {
    const input = await openLoaded([
      session('s1', 1, 'Fix login', 200),
      session('s2', 2, 'Add logout', 100),
    ]);
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(openSessionTab).toHaveBeenCalledWith(2, 's2', 'Add logout', 'claude');
  });

  it('activates a row on click', async () => {
    await openLoaded([session('s1', 1, 'Fix login', 100)]);
    fireEvent.mouseDown(screen.getByText('Fix login'));
    expect(openSessionTab).toHaveBeenCalledWith(1, 's1', 'Fix login', 'claude');
  });

  it('closes on Escape', async () => {
    const input = await openLoaded([]);
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(screen.queryByPlaceholderText(PLACEHOLDER)).toBeNull();
  });

  it('closes on a backdrop click', async () => {
    await openLoaded([]);
    fireEvent.mouseDown(screen.getByTestId('smart-actions-backdrop'));
    expect(screen.queryByPlaceholderText(PLACEHOLDER)).toBeNull();
  });

  it('reports a failed load and still starts new sessions', async () => {
    listAllSessions.mockRejectedValueOnce(new Error('boom'));
    render(<SmartActions />);
    pressShortcut();
    await act(async () => {});
    expect(screen.getByText('Nie udało się wczytać sesji')).toBeInTheDocument();
    const input = screen.getByPlaceholderText(PLACEHOLDER);
    type(input, 'alpha');
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(openNewSessionTab).toHaveBeenCalledWith(1);
  });

  it('says so when nothing matches', async () => {
    const input = await openLoaded([session('s1', 1, 'Fix login', 100)]);
    type(input, 'zzz');
    expect(screen.getByText('— brak —')).toBeInTheDocument();
  });

  it('shows the provider only when more than one is enabled', async () => {
    useStore.setState({ enabledProviders: ['claude', 'codex'] });
    await openLoaded([session('s1', 1, 'Fix login', 100)]);
    expect(screen.getByText('Claude')).toBeInTheDocument();
  });

  it('shows the previous result at once on reopen and replaces it when fresh data arrives', async () => {
    const input = await openLoaded([session('s1', 1, 'Fix login', 100)]);
    fireEvent.keyDown(input, { key: 'Escape' });
    const second = deferred<SessionMeta[]>();
    listAllSessions.mockReturnValueOnce(second.promise);
    pressShortcut();
    expect(screen.getByText('Fix login')).toBeInTheDocument();
    expect(screen.queryByText('Wczytywanie sesji…')).toBeNull();
    await act(async () => { second.resolve([session('s2', 2, 'Add logout', 200)]); });
    expect(screen.getByText('Add logout')).toBeInTheDocument();
    expect(screen.queryByText('Fix login')).toBeNull();
  });

  it('ignores a response that arrives after a newer request', async () => {
    const first = deferred<SessionMeta[]>();
    const second = deferred<SessionMeta[]>();
    listAllSessions.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    render(<SmartActions />);
    pressShortcut();
    pressShortcut();
    pressShortcut();
    await act(async () => { second.resolve([session('s2', 2, 'Add logout', 200)]); });
    await act(async () => { first.resolve([session('s1', 1, 'Fix login', 100)]); });
    expect(screen.getByText('Add logout')).toBeInTheDocument();
    expect(screen.queryByText('Fix login')).toBeNull();
  });

  it('keeps the selection inside a list that shrank after a refresh', async () => {
    const input = await openLoaded([
      session('s1', 1, 'One', 300),
      session('s2', 1, 'Two', 200),
      session('s3', 1, 'Three', 100),
    ]);
    fireEvent.keyDown(input, { key: 'Escape' });
    const fresh = deferred<SessionMeta[]>();
    listAllSessions.mockReturnValueOnce(fresh.promise);
    pressShortcut();
    const reopened = screen.getByPlaceholderText(PLACEHOLDER);
    fireEvent.keyDown(reopened, { key: 'ArrowDown' });
    fireEvent.keyDown(reopened, { key: 'ArrowDown' });
    await act(async () => { fresh.resolve([session('s9', 2, 'Only', 500)]); });
    fireEvent.keyDown(reopened, { key: 'Enter' });
    expect(openSessionTab).toHaveBeenCalledWith(2, 's9', 'Only', 'claude');
  });
});
