import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import type { HuddleMessage, HuddleResult, HuddleSnapshot } from '../types';

export type HuddleSide = 'left' | 'right';

export const bridge = {
  snapshot: () => invoke<HuddleSnapshot | null>('huddle_snapshot'),
  side: () => invoke<HuddleSide>('huddle_side'),
  send: (message: HuddleMessage) => invoke<void>('huddle_send', { message }),
  resize: (width: number, height: number) => invoke<void>('huddle_resize', { width, height }),
  drag: () => invoke<void>('huddle_drag'),
  drop: () => invoke<void>('huddle_drop'),
  onResult: (cb: (result: HuddleResult) => void): Promise<UnlistenFn> =>
    listen<HuddleResult>('huddle:result', e => cb(e.payload)),
  onSnapshot: (cb: (snapshot: HuddleSnapshot) => void): Promise<UnlistenFn> =>
    listen<HuddleSnapshot>('huddle:snapshot', e => cb(e.payload)),
  onSide: (cb: (side: HuddleSide) => void): Promise<UnlistenFn> =>
    listen<HuddleSide>('huddle:side', e => cb(e.payload)),
};
