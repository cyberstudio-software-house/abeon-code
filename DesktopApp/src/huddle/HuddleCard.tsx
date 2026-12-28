import { useState } from 'react';
import type { HuddleCard as Card, HuddleDecision, HuddleLineKind } from '../types';
import { MAX_COMMAND_LINES, isLongText } from './queue';

const PANEL = 'w-[340px] rounded-[14px] border border-border-raised bg-bg-elev';
const BUTTON = 'h-[27px] px-3 rounded-lg text-[12px] font-medium disabled:opacity-40 disabled:pointer-events-none';
const PRIMARY = `${BUTTON} bg-accent text-accent-fg hover:bg-accent-hover`;
const SECONDARY = `${BUTTON} border border-border-strong bg-button text-fg hover:bg-pressed`;
const LINK = 'self-start text-left text-[12px] text-accent hover:text-accent-hover';

const LINE_CLASS: Record<HuddleLineKind, string> = {
  added: 'text-success',
  removed: 'text-danger',
  note: 'text-fg-secondary',
};
const LINE_MARK: Record<HuddleLineKind, string> = { added: '+ ', removed: '− ', note: '' };

export function HuddleCard({ card, title, project, dotClass, result, onDecide, onOpenSession }: {
  card: Card;
  title: string;
  project: string;
  dotClass: string;
  result: string | null;
  onDecide: (decision: HuddleDecision) => void;
  onOpenSession: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const { detail } = card;
  const text = detail.type === 'command' ? detail.command : detail.type === 'tool' ? detail.input : '';
  const collapsed = isLongText(text) && !expanded;
  const count = (kind: HuddleLineKind) =>
    detail.type === 'edit' ? detail.lines.filter(line => line.kind === kind).length : 0;
  const approvable = detail.type === 'command' || detail.type === 'edit' || detail.type === 'tool';

  return (
    <section aria-label={title} className={`${PANEL} p-3 flex flex-col gap-2.5`}>
      <div className="flex items-start gap-2.5">
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-[7px] text-[12px] text-icon">
            <span aria-hidden="true" className={`w-2 h-2 shrink-0 rounded-full ${dotClass}`} />
            <span className="truncate">{project} · {title}</span>
          </div>
          {detail.type === 'edit' && (
            <div className="pt-1 font-mono text-[13px] text-fg-strong break-all">{detail.path}</div>
          )}
          {detail.type === 'tool' && (
            <div className="pt-1 font-mono text-[13px] text-fg-strong break-all">{detail.name}</div>
          )}
          {detail.type === 'question' && (
            <div className="pt-1 text-[13px] text-fg-strong break-words">{detail.question}</div>
          )}
          {detail.type === 'inSession' && <div className="pt-1 text-[13px] text-fg-strong">{detail.text}</div>}
        </div>
        {result && <span role="status" className="text-[12px] text-fg-secondary">{result}</span>}
        {!result && detail.type === 'edit' && (
          <button
            type="button"
            aria-expanded={expanded}
            aria-label="Pokaż zmianę"
            onClick={() => setExpanded(value => !value)}
            className="shrink-0 px-1.5 py-1 rounded-md font-mono text-[12px] hover:bg-track"
          >
            <span className="text-success">+{count('added')}</span>{' '}
            <span className="text-danger">−{count('removed')}</span>
          </button>
        )}
      </div>

      {detail.type === 'command' && detail.notes.map(note => (
        <div key={note} className="text-[12px] font-medium text-warn break-words">{note}</div>
      ))}

      {text && (
        <pre
          className="m-0 max-h-[320px] overflow-auto scroll-thin whitespace-pre-wrap break-all font-mono text-[12.5px] leading-[1.5] text-fg-strong"
          style={collapsed ? { maxHeight: `${MAX_COMMAND_LINES * 1.5}em`, overflow: 'hidden' } : undefined}
        >
          {text}
        </pre>
      )}
      {!result && collapsed && (
        <button type="button" onClick={() => setExpanded(true)} className={LINK}>Pokaż całość</button>
      )}
      {!result && detail.type === 'edit' && expanded && (
        <div className="max-h-[320px] overflow-auto scroll-thin font-mono text-[12px] leading-[1.6]">
          {detail.lines.map((line, index) => (
            <div key={index} className={`whitespace-pre-wrap break-all ${LINE_CLASS[line.kind]}`}>
              {LINE_MARK[line.kind]}{line.text}
            </div>
          ))}
        </div>
      )}

      {!result && approvable && (
        <div className="flex flex-wrap gap-1.5">
          <button type="button" disabled={collapsed} onClick={() => onDecide({ type: 'allow' })} className={PRIMARY}>
            Zezwól
          </button>
          <button type="button" onClick={() => onDecide({ type: 'deny' })} className={SECONDARY}>Odrzuć</button>
          {!expanded && card.suggestions.length > 0 && detail.type !== 'edit' && !collapsed && (
            <button type="button" onClick={() => setExpanded(true)} className="px-2 text-[12px] text-icon hover:text-fg">
              Więcej
            </button>
          )}
        </div>
      )}
      {!result && approvable && expanded && card.suggestions.map((label, index) => (
        <button
          key={index}
          type="button"
          onClick={() => onDecide({ type: 'always', index })}
          className={`${LINK} break-all`}
        >
          {label}
        </button>
      ))}
      {!result && detail.type === 'question' && (
        <div className="flex flex-wrap gap-1.5">
          {detail.options.map((option, index) => (
            <button
              key={index}
              type="button"
              onClick={() => onDecide({ type: 'answer', index })}
              className={`${SECONDARY} h-auto min-h-[27px] py-1 text-left`}
            >
              {option}
            </button>
          ))}
        </div>
      )}
      {!result && detail.type === 'inSession' && (
        <button type="button" onClick={onOpenSession} className={`${SECONDARY} self-start`}>Otwórz sesję</button>
      )}
    </section>
  );
}
