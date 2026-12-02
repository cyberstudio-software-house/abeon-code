import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { useStore } from '../../../store';
import { ShortcutsCategory } from './ShortcutsCategory';

beforeEach(() => {
  useStore.setState({ shortcutOverrides: {} });
});

describe('ShortcutsCategory', () => {
  it('lists the smart actions shortcut with its default binding', () => {
    render(<ShortcutsCategory />);
    expect(screen.getByText('Inteligentne akcje')).toBeInTheDocument();
    expect(screen.getByText('Ctrl+P')).toBeInTheDocument();
  });

  it('renders with a stale override of the removed launcher shortcut', () => {
    useStore.setState({ shortcutOverrides: { openProjectLauncher: 'mod+shift+x' } });
    render(<ShortcutsCategory />);
    expect(screen.getByText('Inteligentne akcje')).toBeInTheDocument();
    expect(screen.queryByText('Ctrl+Shift+X')).toBeNull();
  });
});
