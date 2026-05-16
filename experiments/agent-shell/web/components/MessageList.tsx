// MessageList — assistant-ui Thread shell wired with custom message and
// part components. User and assistant bubbles render markdown text; the
// assistant bubble dispatches `data-thinking` parts to <ThinkingDetails>
// and `data-tool-call` parts to <ToolCard>. Source order is preserved
// because `MessagePrimitive.Parts` walks the parts array.
//
// VIB-175 — scroll-to-bottom affordance: a scroll event listener on the
// thread-viewport tracks whether the user is within 50px of the bottom.
// A ResizeObserver on the same element re-checks on content size changes
// (new messages arriving). When not at the bottom, a floating arrow button
// appears anchored bottom-right of the message-stream area; click →
// smooth-scroll to bottom + re-enables auto-pin.

import type React from 'react';
import { useRef, useEffect, useState, useCallback } from 'react';
import Markdown from 'react-markdown';
import {
  MessagePrimitive,
  ThreadPrimitive,
  useMessage,
  type TextMessagePartComponent,
} from '@assistant-ui/react';
import { ThinkingDetails } from './ThinkingDetails';
import { ToolCard } from './ToolCard';
import { ToolSequenceFold } from './ToolSequenceFold';
import { MermaidBlock } from './MermaidBlock';

// VIB-149 — react-markdown `code` override. ```mermaid fences detour to
// `MermaidBlock`; everything else falls through to the default <code>
// (markdown renders pre+code as usual).
//
// react-markdown 10 passes `className` like `language-<lang>` for fenced
// code blocks and only ever calls the override for the inner <code> —
// the outer <pre> is added by the markdown renderer itself, which is
// fine for non-mermaid blocks. For mermaid we render a top-level <div>
// instead, and react-markdown is content to put that inside <pre>; we
// could fight that with a `pre` override too, but the visual is
// negligible (a thin wrapper) and the extra override surface adds
// complexity for ~zero benefit.
type CodeRendererProps = {
  className?: string;
  children?: React.ReactNode;
};

function CodeRenderer({ className, children, ...rest }: CodeRendererProps) {
  const lang = /language-([^\s]+)/.exec(className ?? '')?.[1];
  if (lang === 'mermaid') {
    const source = typeof children === 'string' ? children : String(children ?? '');
    return <MermaidBlock source={source.replace(/\n$/, '')} />;
  }
  return (
    <code className={className} {...rest}>
      {children}
    </code>
  );
}

const TextPart: TextMessagePartComponent = ({ text }) => (
  <Markdown components={{ code: CodeRenderer }}>{text}</Markdown>
);

function UserMessage() {
  return (
    <MessagePrimitive.Root className="bubble bubble-user">
      <div className="bubble-body">
        <MessagePrimitive.Parts components={{ Text: TextPart }} />
      </div>
    </MessagePrimitive.Root>
  );
}

function AssistantMessage() {
  // Surface terminal error state inline so a failed turn is obvious next
  // to the bubble, rather than only via the top-of-page banner.
  const status = useMessage((s) => s.status);
  const errorMsg =
    status?.type === 'incomplete' && status.reason === 'error'
      ? typeof status.error === 'string'
        ? status.error
        : 'run failed'
      : undefined;
  return (
    <MessagePrimitive.Root className="bubble bubble-assistant">
      <div className="bubble-body">
        <MessagePrimitive.Parts
          components={{
            Text: TextPart,
            data: {
              by_name: {
                thinking: ThinkingDetails,
                'tool-call': ToolCard,
                // VIB-138 — outer fold for consecutive tool-call bursts.
                // Singletons remain `tool-call`; sequences are emitted
                // here by convertMessage.
                'tool-sequence': ToolSequenceFold,
              },
            },
          }}
        />
        {errorMsg && <div className="bubble-error">error: {errorMsg}</div>}
        {status?.type === 'incomplete' && status.reason === 'cancelled' && (
          <div className="bubble-meta">(cancelled)</div>
        )}
      </div>
    </MessagePrimitive.Root>
  );
}

// VIB-175 — threshold (px) below the scroll-bottom at which we consider
// the user "at the bottom" and hide the scroll-to-bottom arrow.
const AT_BOTTOM_THRESHOLD_PX = 50;

export function MessageList() {
  const [atBottom, setAtBottom] = useState(true);
  const outerRef = useRef<HTMLDivElement>(null);

  // VIB-175 — scroll + resize observers on the thread-viewport:
  //   • scroll: re-check on user scroll (or programmatic scrollTo).
  //   • ResizeObserver: re-check when content height changes (new messages
  //     added while the user is pinned at the bottom via autoScroll).
  useEffect(() => {
    const outer = outerRef.current;
    if (!outer) return;

    const viewport = outer.querySelector<HTMLElement>('.thread-viewport');
    if (!viewport) return;

    const checkAtBottom = () => {
      const { scrollTop, scrollHeight, clientHeight } = viewport;
      setAtBottom(scrollHeight - scrollTop - clientHeight < AT_BOTTOM_THRESHOLD_PX);
    };

    checkAtBottom(); // initial state
    viewport.addEventListener('scroll', checkAtBottom, { passive: true });

    // Re-check whenever content height changes (new messages arrive).
    const ro = new ResizeObserver(checkAtBottom);
    ro.observe(viewport);

    return () => {
      viewport.removeEventListener('scroll', checkAtBottom);
      ro.disconnect();
    };
  }, []);

  const scrollToBottom = useCallback(() => {
    const outer = outerRef.current;
    if (!outer) return;
    const viewport = outer.querySelector<HTMLElement>('.thread-viewport');
    if (viewport) {
      viewport.scrollTo({ top: viewport.scrollHeight, behavior: 'smooth' });
    }
  }, []);

  return (
    <div className="thread-outer" ref={outerRef}>
      <ThreadPrimitive.Root className="thread">
        <ThreadPrimitive.Viewport autoScroll className="thread-viewport">
          <ThreadPrimitive.Empty>
            <p className="thread-empty">No messages yet — say hi.</p>
          </ThreadPrimitive.Empty>
          <ThreadPrimitive.Messages
            components={{ UserMessage, AssistantMessage }}
          />
        </ThreadPrimitive.Viewport>
      </ThreadPrimitive.Root>
      {!atBottom && (
        <button
          type="button"
          className="scroll-to-bottom-btn"
          onClick={scrollToBottom}
          aria-label="Scroll to bottom"
          title="Scroll to bottom"
          data-testid="scroll-to-bottom-btn"
        >
          <span aria-hidden="true">↓</span>
        </button>
      )}
    </div>
  );
}
