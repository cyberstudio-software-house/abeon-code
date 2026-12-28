import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HuddleCard, HuddleDetail, HuddleSnapshot } from '../types';
import { bridge } from './bridge';
import { HuddleWidget } from './HuddleWidget';
import { arrange, isLongText } from './queue';

const command = (text: string): HuddleDetail => ({ type: 'command', command: text, notes: [] });
const card = (id: string, detail: HuddleDetail = command(`run ${id}`), suggestions: string[] = []): HuddleCard =>
  ({ id, sessionId: `s-${id}`, folder: 'api', detail, suggestions });
const snapshotOf = (...cards: HuddleCard[]): HuddleSnapshot => ({
  theme: 'dark',
  cards,
  sessions: cards.map(c => ({
    sessionId: c.sessionId, projectName: 'api', title: `Sesja ${c.id}`,
    activity: c.detail.type === 'question' ? 'waitingUser' as const : 'waitingTool' as const,
  })),
});

let confirm: (id: string, applied?: boolean) => void;
let push: (snapshot: HuddleSnapshot) => void;
const send = vi.fn(() => Promise.resolve());

async function show(snapshot: HuddleSnapshot) {
  vi.spyOn(bridge, 'snapshot').mockResolvedValue(snapshot);
  const view = render(<HuddleWidget />);
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  return view;
}
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const openCard = () => screen.getByRole('region').getAttribute('aria-label');

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(bridge, 'onSnapshot').mockImplementation(async cb => {
    push = next => act(() => cb(next));
    return () => {};
  });
  vi.spyOn(bridge, 'onResult').mockImplementation(async cb => {
    confirm = (id, applied = true) => act(() => cb({ id, applied }));
    return () => {};
  });
  vi.spyOn(bridge, 'drop').mockResolvedValue();
  vi.spyOn(bridge, 'onSide').mockResolvedValue(() => {});
  vi.spyOn(bridge, 'side').mockResolvedValue('right');
  vi.spyOn(bridge, 'resize').mockResolvedValue();
  vi.spyOn(bridge, 'drag').mockResolvedValue();
  send.mockClear();
  vi.spyOn(bridge, 'send').mockImplementation(send);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('queue', () => {
  it('opens the oldest card and limits the waiting rows', () => {
    const cards = ['a', 'b', 'c', 'd', 'e', 'f'].map(id => card(id));
    expect(arrange(cards, null)).toMatchObject({ open: { id: 'a' }, hidden: 1 });
    expect(arrange(cards, 'c').waiting.map(c => c.id)).toEqual(['a', 'b', 'd', 'e']);
    expect(arrange([], 'c')).toEqual({ open: null, waiting: [], hidden: 0 });
  });

  it('treats many lines and one very long line as long', () => {
    expect(isLongText('npm test')).toBe(false);
    expect(isLongText('a\n'.repeat(7))).toBe(true);
    expect(isLongText('x'.repeat(400))).toBe(true);
  });
});

describe('HuddleWidget', () => {
  it('ignores a second click so it cannot approve the next request', async () => {
    const [a, b] = [card('a'), card('b')];
    await show(snapshotOf(a, b));
    click('Zezwól');
    expect(send).not.toHaveBeenCalled();
    await wait(400);
    click('Zezwól');
    expect(send).toHaveBeenCalledExactlyOnceWith({ type: 'answer', id: 'a', decision: { type: 'allow' } });
    expect(screen.getByRole('status')).toHaveTextContent('Wysyłanie…');
    confirm('a');
    expect(screen.getByRole('status')).toHaveTextContent('Zezwolono');
    expect(screen.queryByRole('button', { name: 'Zezwól' })).toBeNull();
    push(snapshotOf(b));
    await wait(900);
    expect(openCard()).toBe('Sesja b');
    click('Zezwól');
    expect(send).toHaveBeenCalledTimes(1);
    await wait(400);
    click('Odrzuć');
    expect(send).toHaveBeenLastCalledWith({ type: 'answer', id: 'b', decision: { type: 'deny' } });
  });

  it('keeps a long command unapproved until it is shown in full', async () => {
    await show(snapshotOf(card('a', command('echo x\n'.repeat(10)))));
    await wait(400);
    expect(screen.getByRole('button', { name: 'Zezwól' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Odrzuć' })).toBeEnabled();
    click('Pokaż całość');
    click('Zezwól');
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('keeps the open card when new requests arrive and blinks only unseen ones', async () => {
    const [a, b, c] = [card('a'), card('b'), card('c')];
    await show(snapshotOf(a, b));
    click(/Sesja b/);
    expect(openCard()).toBe('Sesja b');
    push(snapshotOf(a, b, c));
    expect(openCard()).toBe('Sesja b');
    const blinks = (name: RegExp) => screen.getByRole('button', { name }).querySelector('.huddle-blink') !== null;
    expect(blinks(/Sesja a/)).toBe(false);
    expect(blinks(/Sesja c/)).toBe(true);
  });

  it('says so when an answer came too late or was never confirmed', async () => {
    await show(snapshotOf(card('a')));
    await wait(400);
    click('Odrzuć');
    confirm('a', false);
    expect(screen.getByRole('status')).toHaveTextContent('Już nieaktualne');
    await wait(900);
    await wait(400);
    click('Zezwól');
    await wait(3000);
    expect(screen.getByRole('status')).toHaveTextContent('Brak potwierdzenia');
  });

  it('guards the card again after the session list closes', async () => {
    await show(snapshotOf(card('a')));
    await wait(400);
    click(/oczekujące prośby/);
    fireEvent.click(screen.getByRole('button', { name: /Sesja a/ }));
    click('Zezwól');
    expect(send).toHaveBeenCalledExactlyOnceWith({ type: 'openSession', sessionId: 's-a' });
  });

  it('shows the flags of a command', async () => {
    await show(snapshotOf(card('a', { type: 'command', command: 'npm i', notes: ['Uruchomi się poza piaskownicą'] })));
    expect(screen.getByText('Uruchomi się poza piaskownicą')).toBeVisible();
  });

  it('drops a card that was answered in the terminal', async () => {
    await show(snapshotOf(card('a')));
    push(snapshotOf());
    expect(screen.queryByRole('region')).toBeNull();
  });

  it('shows an edit with its diff and permanent options on demand', async () => {
    const detail: HuddleDetail = {
      type: 'edit', path: '/w/a.ts',
      lines: [{ kind: 'removed', text: 'old' }, { kind: 'added', text: 'new' }, { kind: 'added', text: 'more' }],
    };
    await show(snapshotOf(card('a', detail, ['Zezwalaj w tej sesji: edycje plików'])));
    await wait(400);
    expect(screen.queryByText(/old/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Pokaż zmianę' })).toHaveTextContent('+2 −1');
    click('Pokaż zmianę');
    expect(screen.getByText(/old/)).toBeVisible();
    click('Zezwalaj w tej sesji: edycje plików');
    expect(send).toHaveBeenCalledWith({ type: 'answer', id: 'a', decision: { type: 'always', index: 0 } });
  });

  it('answers a question and sends the rest to the session', async () => {
    const question = card('q', { type: 'question', question: 'Gdzie?', options: ['Tu', 'Tam'] });
    const plan = card('p', { type: 'inSession', text: 'Claude przedstawił plan.' });
    await show(snapshotOf(question, plan));
    await wait(400);
    click('Tam');
    expect(send).toHaveBeenCalledWith({ type: 'answer', id: 'q', decision: { type: 'answer', index: 1 } });
    confirm('q');
    push(snapshotOf(plan));
    await wait(900);
    expect(screen.queryByRole('button', { name: 'Zezwól' })).toBeNull();
    click('Otwórz sesję');
    expect(send).toHaveBeenLastCalledWith({ type: 'openSession', sessionId: 's-p' });
  });

  it('lists sessions with their state and tells a drag from a click', async () => {
    await show(snapshotOf(card('a'), card('q', { type: 'question', question: 'Gdzie?', options: ['Tu'] })));
    const pill = screen.getByRole('button', { name: /oczekujące prośby: 2/ });
    fireEvent.mouseDown(pill, { clientX: 0, clientY: 0 });
    fireEvent.mouseMove(pill, { clientX: 10, clientY: 0, buttons: 1 });
    fireEvent.click(pill);
    expect(bridge.drag).toHaveBeenCalledTimes(1);
    expect(pill).toHaveAttribute('aria-expanded', 'false');
    fireEvent.mouseMove(window, { buttons: 1 });
    expect(bridge.drop).not.toHaveBeenCalled();
    fireEvent.mouseMove(window, { buttons: 0 });
    fireEvent.mouseMove(window, { buttons: 0 });
    expect(bridge.drop).toHaveBeenCalledTimes(1);
    fireEvent.mouseDown(pill, { clientX: 0, clientY: 0 });
    fireEvent.click(pill);
    const row = screen.getByRole('button', { name: /Sesja q/ });
    expect(within(row).getByText('Ma pytanie')).toBeVisible();
    fireEvent.click(row);
    expect(send).toHaveBeenCalledWith({ type: 'openSession', sessionId: 's-q' });
  });
});
