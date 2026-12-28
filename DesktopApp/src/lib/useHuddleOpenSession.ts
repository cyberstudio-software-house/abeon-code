import { useEffect } from 'react';
import { useStore } from '../store';
import type { HuddleOpenSession } from '../types';
import { tauri } from './tauri';

const OTHER_WINDOW_WAIT_MS = 250;

function showOwnTab({ sessionId, ptyId }: HuddleOpenSession): boolean {
  const state = useStore.getState();
  const live = state.tabs.filter(tab => tab.kind === 'session' && tab.mode === 'terminal');
  const tab = live.find(t => t.kind === 'session' && ptyId !== null && t.ptyId === ptyId)
    ?? live.find(t => t.kind === 'session' && (t.linkedSessionId ?? t.sessionId) === sessionId);
  if (!tab) return false;
  state.setActive(tab.id);
  state.clearAttention(sessionId);
  return true;
}

function showHistoryTab(sessionId: string) {
  const state = useStore.getState();
  for (const bucket of Object.values(state.sessionsByProject)) {
    const found = bucket.items.find(session => session.id === sessionId);
    if (!found) continue;
    state.openSessionTab(found.projectId, sessionId, found.title, found.provider);
    state.clearAttention(sessionId);
    return;
  }
}

export function useHuddleOpenSession({ fallback }: { fallback: boolean }) {
  useEffect(() => {
    let disposed = false;
    const unlisten: (() => void)[] = [];
    const waiting = new Map<string, ReturnType<typeof setTimeout>>();
    const keep = (fn: () => void) => { if (disposed) fn(); else unlisten.push(fn); };

    const settle = (sessionId: string) => {
      clearTimeout(waiting.get(sessionId));
      waiting.delete(sessionId);
    };
    const open = (target: HuddleOpenSession) => {
      if (showOwnTab(target)) {
        void tauri.emitHuddleSessionShown(target.sessionId);
        void tauri.raiseWindow();
        return;
      }
      if (!fallback) return;
      settle(target.sessionId);
      waiting.set(target.sessionId, setTimeout(() => {
        waiting.delete(target.sessionId);
        showHistoryTab(target.sessionId);
        void tauri.raiseWindow();
      }, OTHER_WINDOW_WAIT_MS));
    };

    const start = async () => {
      if (fallback) keep(await tauri.onHuddleSessionShown(settle));
      keep(await tauri.onHuddleOpenSession(open));
    };
    start().catch(error => console.error('[huddle] open session listener failed', error));
    return () => {
      disposed = true;
      unlisten.forEach(fn => fn());
      waiting.forEach(timer => clearTimeout(timer));
    };
  }, [fallback]);
}
