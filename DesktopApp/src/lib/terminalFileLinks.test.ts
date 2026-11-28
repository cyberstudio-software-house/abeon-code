import { describe, expect, it } from 'vitest';
import { fileLinkAction } from './terminalFileLinks';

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
