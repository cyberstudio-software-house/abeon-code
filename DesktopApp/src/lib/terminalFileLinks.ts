import { isMarkdownPath } from './fileText';

export type FileLinkAction = 'preview' | 'system' | 'editor';

const IMAGE_PATH_RE = /\.(png|jpe?g|gif|webp|svg)$/i;
const SYSTEM_VIEWER_PATH_RE = /\.pdf$/i;

export function fileLinkAction(path: string, line?: number): FileLinkAction {
  if (IMAGE_PATH_RE.test(path)) return 'preview';
  if (isMarkdownPath(path)) return line === undefined ? 'preview' : 'editor';
  if (SYSTEM_VIEWER_PATH_RE.test(path)) return 'system';
  return 'editor';
}
