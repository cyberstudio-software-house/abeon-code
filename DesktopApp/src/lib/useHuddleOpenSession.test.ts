import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useStore } from '../store';
import type { HuddleOpenSession } from '../types';
import { tauri } from './tauri';
import { useHuddleOpenSession } from './useHuddleOpenSession';

const tab = (sessionId: string, ptyId: string) => ({
  kind: 'session' as const, id: `session:${sessionId}`, projectId: 1, sessionId, title: sessionId,
  mode: 'terminal' as const, ptyId,
});

describe('useHuddleOpenSession', () => {
  let open: (target: HuddleOpenSession) => void;
  let shown: (sessionId: string) => void;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(tauri, 'onHuddleOpenSession').mockImplementation(async cb => { open = cb; return () => {}; });
    vi.spyOn(tauri, 'onHuddleSessionShown').mockImplementation(async cb => { shown = cb; return () => {}; });
    vi.spyOn(tauri, 'emitHuddleSessionShown').mockResolvedValue(undefined);
    vi.spyOn(tauri, 'raiseWindow').mockResolvedValue(undefined);
    useStore.setState({
      tabs: [tab('old', 'pty-1'), tab('other', 'pty-2')],
      activeTabId: 'session:other',
      openSessionTab: vi.fn(),
      sessionsByProject: { 1: { items: [{ id: 'far', projectId: 1, title: 'Far', provider: 'claude' }], hasMore: false } } as never,
    });
  });
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

  const mount = async (fallback: boolean) => {
    renderHook(() => useHuddleOpenSession({ fallback }));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  };

  it('activates the tab that owns the terminal, even after its session id changed', async () => {
    await mount(false);
    act(() => open({ sessionId: 'cleared', ptyId: 'pty-1' }));
    expect(useStore.getState().activeTabId).toBe('session:old');
    expect(tauri.emitHuddleSessionShown).toHaveBeenCalledWith('cleared');
    expect(tauri.raiseWindow).toHaveBeenCalledTimes(1);
  });

  it('leaves a session shown by another window alone', async () => {
    await mount(true);
    act(() => { open({ sessionId: 'far', ptyId: 'pty-9' }); shown('far'); vi.advanceTimersByTime(1000); });
    expect(useStore.getState().openSessionTab).not.toHaveBeenCalled();
    expect(tauri.raiseWindow).not.toHaveBeenCalled();
  });

  it('opens the history only in the main window when nobody has the session', async () => {
    await mount(true);
    act(() => { open({ sessionId: 'far', ptyId: null }); vi.advanceTimersByTime(1000); });
    expect(useStore.getState().openSessionTab).toHaveBeenCalledWith(1, 'far', 'Far', 'claude');
    expect(tauri.raiseWindow).toHaveBeenCalledTimes(1);
  });

  it('does nothing in a detached window without the session', async () => {
    await mount(false);
    act(() => { open({ sessionId: 'far', ptyId: null }); vi.advanceTimersByTime(1000); });
    expect(useStore.getState().openSessionTab).not.toHaveBeenCalled();
    expect(tauri.raiseWindow).not.toHaveBeenCalled();
  });
});
