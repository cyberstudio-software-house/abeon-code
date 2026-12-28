import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { tauri } from '../../../lib/tauri';
import { useStore } from '../../../store';
import { NotificationsCategory } from './NotificationsCategory';

describe('NotificationsCategory session widget', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(tauri, 'attentionHookStatus').mockResolvedValue(false);
    vi.spyOn(tauri, 'setSetting').mockResolvedValue(undefined);
    useStore.setState({ huddleEnabled: false });
  });

  it('is off by default and is saved when switched on', async () => {
    vi.spyOn(tauri, 'huddleStatus').mockResolvedValue({ state: 'running' });
    render(<NotificationsCategory />);
    const toggle = screen.getByRole('switch', { name: 'Widżet sesji' });
    expect(toggle).not.toBeChecked();
    expect(tauri.huddleStatus).not.toHaveBeenCalled();
    fireEvent.click(toggle);
    expect(useStore.getState().huddleEnabled).toBe(true);
    await vi.waitFor(() => expect(tauri.setSetting).toHaveBeenCalledWith('huddleEnabled', 'true'));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('shows why the widget did not start', async () => {
    vi.spyOn(tauri, 'huddleStatus').mockResolvedValue({ state: 'failed', reason: 'Brak XWayland.' });
    useStore.setState({ huddleEnabled: true });
    render(<NotificationsCategory />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Brak XWayland.');
  });
});
