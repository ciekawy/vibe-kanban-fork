// MessageList — assistant-ui Thread shell wired with custom message and
// part components. User and assistant bubbles render markdown text; the
// assistant bubble dispatches `data-thinking` parts to <ThinkingDetails>
// and `data-tool-call` parts to <ToolCard>. Source order is preserved
// because `MessagePrimitive.Parts` walks the parts array.

import type React from 'react';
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

export function MessageList() {
  return (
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
  );
}
