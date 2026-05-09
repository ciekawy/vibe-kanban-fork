// MessageList — assistant-ui Thread shell wired with custom message and
// part components. User and assistant bubbles render markdown text; the
// assistant bubble dispatches `data-thinking` parts to <ThinkingDetails>
// and `data-tool-call` parts to <ToolCard>. Source order is preserved
// because `MessagePrimitive.Parts` walks the parts array.

import Markdown from 'react-markdown';
import {
  MessagePrimitive,
  ThreadPrimitive,
  useMessage,
  type TextMessagePartComponent,
} from '@assistant-ui/react';
import { ThinkingDetails } from './ThinkingDetails';
import { ToolCard } from './ToolCard';

const TextPart: TextMessagePartComponent = ({ text }) => (
  <Markdown>{text}</Markdown>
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
