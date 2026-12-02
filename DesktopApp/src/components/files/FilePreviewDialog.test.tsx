import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

const toastMock = vi.hoisted(() => ({ error: vi.fn() }));
vi.mock('sonner', () => ({ toast: toastMock }));

import { useStore } from '../../store';
import { tauri } from '../../lib/tauri';
import type { FilePreviewResponse } from '../../types';
import { FilePreviewDialog } from './FilePreviewDialog';

const PROJECT = { id: 1, name: 'Demo', path: '/home/u/demo' };

const image = (overrides: Partial<FilePreviewResponse> = {}): FilePreviewResponse => ({
  kind: 'image',
  data_url: 'data:image/png;base64,AAAA',
  version: '1-4',
  size: 4,
  path: '/tmp/abeoncode-images/c1d27a43.png',
  project_path: null,
  ...overrides,
} as FilePreviewResponse);

const markdown = (overrides: Partial<FilePreviewResponse> = {}): FilePreviewResponse => ({
  kind: 'text',
  content: '# Specyfikacja\n\nTreść wymagań.',
  version: '1-30',
  size: 30,
  path: '/home/u/demo/docs/spec.md',
  project_path: 'docs/spec.md',
  ...overrides,
} as FilePreviewResponse);

describe('FilePreviewDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.restoreAllMocks();
    useStore.setState({ projects: [PROJECT as never], tabs: [], activeTabId: null });
    vi.spyOn(tauri, 'openInEditor').mockResolvedValue(undefined);
  });

  const renderDialog = (path: string, onClose = vi.fn(), projectId: number | null = 1) => {
    render(<FilePreviewDialog projectId={projectId} path={path} onClose={onClose} />);
    return onClose;
  };

  it('shows an image from outside the project without the tab button', async () => {
    const read = vi.spyOn(tauri, 'readPreviewFile').mockResolvedValue(image());
    renderDialog('/tmp/abeoncode-images/c1d27a43.png');

    const img = await screen.findByRole('img', { name: 'c1d27a43.png' });
    expect(img.getAttribute('src')).toBe('data:image/png;base64,AAAA');
    expect(read).toHaveBeenCalledWith(1, '/tmp/abeoncode-images/c1d27a43.png');
    expect(screen.getByRole('dialog', { name: 'c1d27a43.png' })).toBeTruthy();
    expect(screen.getByText('/tmp/abeoncode-images/c1d27a43.png')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Otwórz w zakładce' })).toBeNull();
  });

  it('renders Markdown', async () => {
    vi.spyOn(tauri, 'readPreviewFile').mockResolvedValue(markdown());
    renderDialog('docs/spec.md');

    expect(await screen.findByRole('heading', { name: 'Specyfikacja' })).toBeTruthy();
    expect(screen.getByText('Treść wymagań.')).toBeTruthy();
  });

  it('opens a project file in a file tab and closes', async () => {
    vi.spyOn(tauri, 'readPreviewFile').mockResolvedValue(markdown());
    const onClose = renderDialog('docs/spec.md');

    fireEvent.click(await screen.findByRole('button', { name: 'Otwórz w zakładce' }));

    const state = useStore.getState();
    expect(state.tabs).toEqual([expect.objectContaining({ kind: 'file', projectId: 1, path: 'docs/spec.md' })]);
    expect(state.activeTabId).toBe('file:1:docs/spec.md');
    expect(onClose).toHaveBeenCalled();
  });

  it('has no tab button without a project', async () => {
    vi.spyOn(tauri, 'readPreviewFile').mockResolvedValue(markdown());
    renderDialog('/home/u/demo/docs/spec.md', vi.fn(), null);

    await screen.findByRole('heading', { name: 'Specyfikacja' });
    expect(screen.queryByRole('button', { name: 'Otwórz w zakładce' })).toBeNull();
  });

  it('opens the resolved path in the editor', async () => {
    vi.spyOn(tauri, 'readPreviewFile').mockResolvedValue(image());
    renderDialog('/tmp/abeoncode-images/c1d27a43.png');

    fireEvent.click(await screen.findByRole('button', { name: 'Otwórz w edytorze' }));

    expect(tauri.openInEditor).toHaveBeenCalledWith('/home/u/demo', '/tmp/abeoncode-images/c1d27a43.png');
  });

  it('reports a failed editor launch', async () => {
    vi.spyOn(tauri, 'readPreviewFile').mockResolvedValue(image());
    vi.spyOn(tauri, 'openInEditor').mockRejectedValue('No editor found');
    renderDialog('/tmp/abeoncode-images/c1d27a43.png');

    fireEvent.click(await screen.findByRole('button', { name: 'Otwórz w edytorze' }));

    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith('Nie udało się otworzyć edytora'));
  });

  it('explains a missing file', async () => {
    vi.spyOn(tauri, 'readPreviewFile').mockRejectedValue({ code: 'not_found', message: 'not found: /tmp/x.png' });
    renderDialog('/tmp/x.png');

    expect(await screen.findByText('Plik już nie istnieje')).toBeTruthy();
    expect(screen.getByText('Pliki tymczasowe sesji, np. wklejone obrazki, są usuwane po jej zamknięciu.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Otwórz w edytorze' })).toBeNull();
  });

  it('shows other errors with their message', async () => {
    vi.spyOn(tauri, 'readPreviewFile').mockRejectedValue({ code: 'io', message: 'io: permission denied' });
    renderDialog('/root/a.png');

    expect(await screen.findByText('Nie udało się otworzyć pliku')).toBeTruthy();
    expect(screen.getByText('io: permission denied')).toBeTruthy();
  });

  it('describes files it cannot show', async () => {
    vi.spyOn(tauri, 'readPreviewFile').mockResolvedValue({
      kind: 'tooLarge', version: '1-2', size: 12 * 1024 * 1024, path: '/tmp/big.png', project_path: null,
    });
    renderDialog('/tmp/big.png');

    expect(await screen.findByText('Plik jest za duży, aby go pokazać (12.0 MB)')).toBeTruthy();
  });

  it('closes on Escape and on a click outside the panel', async () => {
    vi.spyOn(tauri, 'readPreviewFile').mockResolvedValue(image());
    const onClose = renderDialog('/tmp/abeoncode-images/c1d27a43.png');
    const dialog = await screen.findByRole('dialog');

    fireEvent.click(dialog);
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);

    fireEvent.click(dialog.parentElement!);
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('takes the keyboard on open', async () => {
    vi.spyOn(tauri, 'readPreviewFile').mockResolvedValue(image());
    renderDialog('/tmp/abeoncode-images/c1d27a43.png');

    await screen.findByRole('img');
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Zamknij' }));
  });
});
