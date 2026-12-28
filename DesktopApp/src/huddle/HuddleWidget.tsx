import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { HuddleCard as Card, HuddleDecision, HuddleSession, HuddleSnapshot, SessionActivity } from '../types';
import { ACTIVITY_DOT } from '../lib/activity';
import { applyTheme, type ThemeMode } from '../styles/theme';
import { bridge, type HuddleSide } from './bridge';
import { HuddleCard } from './HuddleCard';
import { CLICK_GUARD_MS, CONFIRM_TIMEOUT_MS, MAX_WAITING, RESULT_MS, arrange } from './queue';

const DRAG_THRESHOLD = 4;
const PANEL = 'w-[340px] rounded-[14px] border border-border-raised bg-bg-elev p-1';
const DECISION_LABEL: Record<HuddleDecision['type'], string> = {
  allow: 'Zezwolono',
  always: 'Zezwolono',
  deny: 'Odrzucono',
  answer: 'Wysłano',
};
const STATE_LABEL: Record<SessionActivity, string> = {
  running: 'Pracuje',
  waitingTool: 'Czeka na zgodę',
  waitingUser: 'Czeka na Ciebie',
  idle: 'Bezczynna',
};
const STATE_TEXT: Record<SessionActivity, string> = {
  running: 'text-accent',
  waitingTool: 'text-pink',
  waitingUser: 'text-info',
  idle: 'text-muted',
};
const SENDING_LABEL = 'Wysyłanie…';
const STALE_LABEL = 'Już nieaktualne';
const UNCONFIRMED_LABEL = 'Brak potwierdzenia';

type Answered = { card: Card; label: string; success: string; settled: boolean };

const EMPTY: HuddleSnapshot = { sessions: [], cards: [], theme: 'dark' };

const cardActivity = (card: Card): SessionActivity =>
  card.detail.type === 'question' || card.detail.type === 'inSession' ? 'waitingUser' : 'waitingTool';
const cardState = (card: Card) =>
  card.detail.type === 'question' ? 'Ma pytanie' : STATE_LABEL[cardActivity(card)];

function useSnapshot() {
  const [snapshot, setSnapshot] = useState<HuddleSnapshot>(EMPTY);
  const [side, setSide] = useState<HuddleSide>('right');
  useEffect(() => {
    let disposed = false;
    let received = false;
    const unlisten: (() => void)[] = [];
    const keep = (fn: () => void) => { if (disposed) fn(); else unlisten.push(fn); };
    const start = async () => {
      keep(await bridge.onSide(setSide));
      keep(await bridge.onSnapshot(next => { received = true; setSnapshot(next); }));
      const [first, initialSide] = await Promise.all([bridge.snapshot(), bridge.side()]);
      if (disposed) return;
      setSide(initialSide);
      if (first && !received) setSnapshot(first);
    };
    start().catch(error => console.error('[huddle] start failed', error));
    return () => { disposed = true; unlisten.forEach(fn => fn()); };
  }, []);
  useEffect(() => applyTheme(snapshot.theme as ThemeMode), [snapshot.theme]);
  return { snapshot, side };
}

export function HuddleWidget() {
  const { snapshot, side } = useSnapshot();
  const [openId, setOpenId] = useState<string | null>(null);
  const [seen, setSeen] = useState<ReadonlySet<string>>(new Set());
  const [listOpen, setListOpen] = useState(false);
  const [answered, setAnswered] = useState<Answered | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const guardUntil = useRef(0);
  const pressed = useRef<{ x: number; y: number } | null>(null);
  const dragged = useRef(false);
  const dropPending = useRef(false);

  const pending = snapshot.cards.filter(card => card.id !== answered?.card.id);
  const queue = arrange(pending, openId);
  const shown = answered?.card ?? queue.open;
  const waiting = answered ? pending.slice(0, MAX_WAITING) : queue.waiting;
  const hidden = answered ? Math.max(0, pending.length - MAX_WAITING) : queue.hidden;
  const shownId = shown?.id ?? null;

  const answering = answered !== null;
  useLayoutEffect(() => {
    guardUntil.current = Date.now() + CLICK_GUARD_MS;
  }, [shownId, listOpen, answering]);

  useLayoutEffect(() => {
    if (!shownId) return;
    setOpenId(shownId);
    setSeen(previous => new Set(previous).add(shownId));
  }, [shownId]);

  useEffect(() => {
    if (!answered) return;
    const timer = answered.settled
      ? setTimeout(() => setAnswered(null), RESULT_MS)
      : setTimeout(() => setAnswered({ ...answered, label: UNCONFIRMED_LABEL, settled: true }), CONFIRM_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [answered]);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | null = null;
    bridge.onResult(({ id, applied }) => setAnswered(current =>
      current && !current.settled && current.card.id === id
        ? { ...current, label: applied ? current.success : STALE_LABEL, settled: true }
        : current,
    ))
      .then(fn => { if (disposed) fn(); else unlisten = fn; })
      .catch(error => console.error('[huddle] result listener failed', error));
    return () => { disposed = true; unlisten?.(); };
  }, []);

  useEffect(() => {
    const onPointer = (e: MouseEvent) => {
      if (!dropPending.current || e.buttons !== 0) return;
      dropPending.current = false;
      void bridge.drop();
    };
    const events = ['mousemove', 'mouseover', 'mouseup'] as const;
    for (const name of events) window.addEventListener(name, onPointer, true);
    return () => { for (const name of events) window.removeEventListener(name, onPointer, true); };
  }, []);

  useLayoutEffect(() => {
    const element = root.current;
    if (!element) return;
    const report = () => void bridge.resize(Math.ceil(element.offsetWidth), Math.ceil(element.offsetHeight));
    report();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(report);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const sessionOf = (card: Card): Pick<HuddleSession, 'title' | 'projectName'> =>
    snapshot.sessions.find(session => session.sessionId === card.sessionId)
    ?? { title: 'Nowa sesja', projectName: card.folder };

  const decide = (card: Card, decision: HuddleDecision) => {
    if (answered || Date.now() < guardUntil.current) return;
    setAnswered({ card, label: SENDING_LABEL, success: DECISION_LABEL[decision.type], settled: false });
    bridge.send({ type: 'answer', id: card.id, decision }).catch(error => {
      console.error('[huddle] answer failed', error);
      setAnswered(null);
    });
  };

  const openSession = (sessionId: string) => {
    setListOpen(false);
    void bridge.send({ type: 'openSession', sessionId });
  };

  const alerting = new Set(waiting.filter(card => !seen.has(card.id)).map(card => card.sessionId));
  const total = pending.length;

  return (
    <div
      ref={root}
      className={`flex w-max flex-col gap-1.5 p-1 text-[13px] text-fg ${side === 'left' ? 'items-start' : 'items-end'}`}
    >
      <button
        type="button"
        aria-expanded={listOpen}
        aria-label={`Sesje: ${snapshot.sessions.length}, oczekujące prośby: ${total}`}
        onMouseDown={e => { pressed.current = { x: e.clientX, y: e.clientY }; dragged.current = false; }}
        onMouseMove={e => {
          const start = pressed.current;
          if (!start || e.buttons !== 1) return;
          if (Math.hypot(e.clientX - start.x, e.clientY - start.y) <= DRAG_THRESHOLD) return;
          pressed.current = null;
          dragged.current = true;
          dropPending.current = true;
          void bridge.drag();
        }}
        onClick={() => { if (!dragged.current) setListOpen(open => !open); dragged.current = false; }}
        className="flex h-7 items-center gap-1.5 rounded-full border border-border-raised bg-bg-elev px-[11px] text-[12px] text-fg-secondary"
      >
        {snapshot.sessions.length === 0 && <span aria-hidden="true" className="h-2 w-2 rounded-full bg-faint" />}
        {snapshot.sessions.map(session => (
          <span
            key={session.sessionId}
            aria-hidden="true"
            className={`h-2 w-2 rounded-full ${ACTIVITY_DOT[session.activity]}${alerting.has(session.sessionId) ? ' huddle-blink' : ''}`}
          />
        ))}
        {total > 0 && <span className="pl-0.5 font-medium tabular-nums">{total}</span>}
      </button>

      {listOpen && (
        <div className={PANEL}>
          {snapshot.sessions.length === 0 && <div className="px-2.5 py-2 text-[12px] text-icon">Brak aktywnych sesji</div>}
          {snapshot.sessions.map(session => {
            const asks = snapshot.cards.some(c => c.sessionId === session.sessionId && c.detail.type === 'question');
            return (
              <button
                key={session.sessionId}
                type="button"
                onClick={() => openSession(session.sessionId)}
                className="flex w-full items-center gap-2.5 rounded-[10px] px-2.5 py-2 text-left hover:bg-track"
              >
                <span aria-hidden="true" className={`h-2 w-2 shrink-0 rounded-full ${ACTIVITY_DOT[session.activity]}`} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium text-fg-strong">{session.title}</span>
                  <span className="block truncate text-[12px] text-icon">{session.projectName}</span>
                </span>
                <span className={`shrink-0 text-[12px] ${STATE_TEXT[session.activity]}`}>
                  {asks ? 'Ma pytanie' : STATE_LABEL[session.activity]}
                </span>
              </button>
            );
          })}
        </div>
      )}

      {!listOpen && shown && (
        <HuddleCard
          key={shown.id}
          card={shown}
          title={sessionOf(shown).title}
          project={sessionOf(shown).projectName}
          dotClass={ACTIVITY_DOT[cardActivity(shown)]}
          result={answered?.label ?? null}
          onDecide={decision => decide(shown, decision)}
          onOpenSession={() => openSession(shown.sessionId)}
        />
      )}

      {!listOpen && waiting.length > 0 && (
        <div className={PANEL}>
          {waiting.map(card => (
            <button
              key={card.id}
              type="button"
              disabled={answered !== null}
              onClick={() => setOpenId(card.id)}
              className="flex h-[30px] w-full items-center gap-2 rounded-[10px] px-2.5 text-left text-[12px] text-fg-secondary hover:bg-track"
            >
              <span
                aria-hidden="true"
                className={`h-2 w-2 shrink-0 rounded-full ${ACTIVITY_DOT[cardActivity(card)]}${seen.has(card.id) ? '' : ' huddle-blink'}`}
              />
              <span className="min-w-0 flex-1 truncate">{sessionOf(card).projectName} · {sessionOf(card).title}</span>
              <span className={`shrink-0 ${STATE_TEXT[cardActivity(card)]}`}>{cardState(card)}</span>
            </button>
          ))}
        </div>
      )}
      {!listOpen && hidden > 0 && (
        <span className="rounded-full bg-bg-elev px-[11px] py-0.5 text-[12px] text-fg-secondary">+{hidden} więcej</span>
      )}
    </div>
  );
}
