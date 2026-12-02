import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const h = vi.hoisted(() => ({
  state: {} as Record<string, unknown>,
  add: vi.fn(),
  create: vi.fn(),
  openSession: vi.fn(),
  open: vi.fn(),
}));
vi.mock('../../store', () => ({ useStore: (sel: (s: unknown) => unknown) => sel(h.state) }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: h.open }));
vi.mock('../../lib/tauri', () => ({
  tauri: { detectScripts: vi.fn().mockResolvedValue([]), addAction: vi.fn() },
}));

import { AddProjectDialog } from './AddProjectDialog';

describe('AddProjectDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.state = {
      addProject: h.add,
      createProject: h.create,
      openNewSessionTab: h.openSession,
      projectsBasePath: '/home/u/projects',
    };
  });

  it('opens in the new-directory mode with the location prefilled', () => {
    render(<AddProjectDialog onClose={() => {}} />);
    expect(screen.getByRole('button', { name: 'Nowy katalog' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByLabelText('Lokalizacja')).toHaveValue('/home/u/projects');
  });

  it('previews the path without a doubled slash', () => {
    render(<AddProjectDialog onClose={() => {}} />);
    fireEvent.change(screen.getByLabelText('Lokalizacja'), { target: { value: '/home/u/projects/' } });
    fireEvent.change(screen.getByLabelText('Nazwa'), { target: { value: ' moj-projekt ' } });
    expect(screen.getByText('Zostanie utworzony: /home/u/projects/moj-projekt')).toBeInTheDocument();
  });

  it('disables the create button while the location or the name is empty', () => {
    render(<AddProjectDialog onClose={() => {}} />);
    expect(screen.getByText('Utwórz i otwórz sesję')).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Nazwa'), { target: { value: 'x' } });
    expect(screen.getByText('Utwórz i otwórz sesję')).toBeEnabled();
    fireEvent.change(screen.getByLabelText('Lokalizacja'), { target: { value: ' ' } });
    expect(screen.getByText('Utwórz i otwórz sesję')).toBeDisabled();
  });

  it('creates the project, closes and opens its first session', async () => {
    h.create.mockResolvedValue({ id: 5 });
    const onClose = vi.fn();
    render(<AddProjectDialog onClose={onClose} />);
    fireEvent.change(screen.getByLabelText('Nazwa'), { target: { value: ' moj-projekt ' } });
    fireEvent.click(screen.getByText('Utwórz i otwórz sesję'));
    await waitFor(() => expect(h.openSession).toHaveBeenCalledWith(5));
    expect(h.create).toHaveBeenCalledWith('/home/u/projects', 'moj-projekt');
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('shows the error and stays open when creating fails', async () => {
    h.create.mockRejectedValue({
      code: 'invalid_path',
      message: 'invalid path /home/u/projects/x: katalog już istnieje — użyj trybu „Istniejący katalog”',
    });
    const onClose = vi.fn();
    render(<AddProjectDialog onClose={onClose} />);
    fireEvent.change(screen.getByLabelText('Nazwa'), { target: { value: 'x' } });
    fireEvent.click(screen.getByText('Utwórz i otwórz sesję'));
    expect(await screen.findByText(/katalog już istnieje/)).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
    expect(h.openSession).not.toHaveBeenCalled();
  });

  it('creates once when the button is clicked twice', () => {
    h.create.mockReturnValue(new Promise(() => {}));
    render(<AddProjectDialog onClose={() => {}} />);
    fireEvent.change(screen.getByLabelText('Nazwa'), { target: { value: 'x' } });
    fireEvent.click(screen.getByText('Utwórz i otwórz sesję'));
    fireEvent.click(screen.getByText('Utwórz i otwórz sesję'));
    expect(h.create).toHaveBeenCalledTimes(1);
  });

  it('lets the user retry after creating fails', async () => {
    h.create
      .mockRejectedValueOnce({ code: 'io', message: 'io: brak uprawnień' })
      .mockResolvedValueOnce({ id: 5 });
    render(<AddProjectDialog onClose={() => {}} />);
    fireEvent.change(screen.getByLabelText('Nazwa'), { target: { value: 'x' } });
    fireEvent.click(screen.getByText('Utwórz i otwórz sesję'));
    expect(await screen.findByText('io: brak uprawnień')).toBeInTheDocument();
    expect(screen.getByText('Utwórz i otwórz sesję')).toBeEnabled();
    fireEvent.click(screen.getByText('Utwórz i otwórz sesję'));
    await waitFor(() => expect(h.openSession).toHaveBeenCalledWith(5));
    expect(h.create).toHaveBeenCalledTimes(2);
  });

  it('does not open a session when creating finishes after cancelling', async () => {
    let finish: (p: { id: number }) => void = () => {};
    h.create.mockReturnValue(new Promise(resolve => { finish = resolve; }));
    const onClose = vi.fn();
    render(<AddProjectDialog onClose={onClose} />);
    fireEvent.change(screen.getByLabelText('Nazwa'), { target: { value: 'x' } });
    fireEvent.click(screen.getByText('Utwórz i otwórz sesję'));
    fireEvent.click(screen.getByText('Anuluj'));
    expect(onClose).toHaveBeenCalledOnce();
    finish({ id: 5 });
    await new Promise(r => setTimeout(r, 0));
    expect(h.openSession).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('prefills the existing-directory path with the new-directory target', async () => {
    h.add.mockResolvedValue({ id: 9 });
    render(<AddProjectDialog onClose={() => {}} />);
    fireEvent.change(screen.getByLabelText('Nazwa'), { target: { value: 'x' } });
    fireEvent.click(screen.getByRole('button', { name: 'Istniejący katalog' }));
    expect(screen.getByLabelText('Ścieżka')).toHaveValue('/home/u/projects/x');
    fireEvent.click(screen.getByText('Dodaj'));
    await waitFor(() => expect(h.add).toHaveBeenCalledWith('x', '/home/u/projects/x'));
  });

  it('keeps a path the user already entered when switching modes', () => {
    render(<AddProjectDialog onClose={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Istniejący katalog' }));
    fireEvent.change(screen.getByLabelText('Ścieżka'), { target: { value: '/p/inny' } });
    fireEvent.click(screen.getByRole('button', { name: 'Nowy katalog' }));
    fireEvent.change(screen.getByLabelText('Nazwa'), { target: { value: 'x' } });
    fireEvent.click(screen.getByRole('button', { name: 'Istniejący katalog' }));
    expect(screen.getByLabelText('Ścieżka')).toHaveValue('/p/inny');
  });

  it('picks the location with the folder dialog', async () => {
    h.open.mockResolvedValue('/picked');
    render(<AddProjectDialog onClose={() => {}} />);
    fireEvent.click(screen.getByText('Wybierz…'));
    await waitFor(() => expect(screen.getByLabelText('Lokalizacja')).toHaveValue('/picked'));
    expect(h.open).toHaveBeenCalledWith(expect.objectContaining({ directory: true, defaultPath: '/home/u/projects' }));
  });

  it('keeps the existing-directory mode adding without opening a session', async () => {
    h.add.mockResolvedValue({ id: 9 });
    const onClose = vi.fn();
    render(<AddProjectDialog onClose={onClose} />);
    fireEvent.click(screen.getByRole('button', { name: 'Istniejący katalog' }));
    fireEvent.change(screen.getByLabelText('Ścieżka'), { target: { value: '/p/x' } });
    fireEvent.change(screen.getByLabelText('Nazwa'), { target: { value: 'x' } });
    fireEvent.click(screen.getByText('Dodaj'));
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(h.add).toHaveBeenCalledWith('x', '/p/x');
    expect(h.openSession).not.toHaveBeenCalled();
  });
});
