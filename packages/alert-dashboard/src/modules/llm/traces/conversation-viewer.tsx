import { Button, Chip, CodeBlock, State } from "@shepherdjerred/console-ui";
import { ChevronRightIcon } from "lucide-react";
import { useState } from "react";

import { formatInt } from "#modules/llm/presentation.ts";
import { formatJsonPretty } from "#modules/llm/payload-helpers.ts";

import {
  requestMessages,
  responseMessages,
  splitTurn,
  toolNames,
} from "./conversation.ts";
import type {
  ConversationMessage,
  ConversationPart,
} from "./message-formats.ts";

const LONG_TEXT = 4000;

function MessageText({ text }: { readonly text: string }): React.JSX.Element {
  const [all, setAll] = useState(false);
  const cut = !all && text.length > LONG_TEXT;
  return (
    <div className="llm-message-text">
      {cut ? `${text.slice(0, LONG_TEXT)}…` : text}
      {text.length > LONG_TEXT ? (
        <div>
          <Button
            aria-expanded={all}
            onClick={() => {
              setAll(!all);
            }}
          >
            {all
              ? "Show less"
              : `Show all ${formatInt(text.length)} characters`}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function asText(value: unknown): string {
  return typeof value === "string" ? value : formatJsonPretty(value);
}

/** Built only once opened: an agent's context can hold megabytes. */
function Fold({
  title,
  count,
  defaultOpen = false,
  render,
}: {
  readonly title: string;
  readonly count?: string;
  readonly defaultOpen?: boolean;
  readonly render: () => React.ReactNode;
}): React.JSX.Element {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <details
      className="llm-fold"
      open={open}
      onToggle={(event) => {
        setOpen(event.currentTarget.open);
      }}
    >
      <summary className="llm-fold-head">
        <ChevronRightIcon aria-hidden="true" />
        <span>{title}</span>
        {count === undefined ? null : <span className="ui-count">{count}</span>}
      </summary>
      {open ? render() : null}
    </details>
  );
}

function Part({
  part,
  names,
}: {
  readonly part: ConversationPart;
  readonly names: ReadonlyMap<string, string>;
}): React.JSX.Element {
  switch (part.kind) {
    case "text":
      return <MessageText text={part.text} />;
    case "thinking":
      return part.text === "" ? (
        <p className="llm-muted">Thinking, not returned by the provider</p>
      ) : (
        <Fold
          title="Thinking"
          count={`${formatInt(part.text.length)} characters`}
          render={() => <MessageText text={part.text} />}
        />
      );
    case "tool_call":
      return (
        <Fold
          title={`${part.name}()`}
          count="call"
          defaultOpen
          render={() => (
            <CodeBlock
              code={asText(part.input)}
              label={`Arguments of ${part.name}`}
              wrap
            />
          )}
        />
      );
    case "tool_result": {
      const name =
        (part.id === null ? undefined : names.get(part.id)) ?? "tool";
      const output = asText(part.output);
      return (
        <Fold
          title={`${name} result`}
          count={`${formatInt(output.length)} characters`}
          defaultOpen={output.length <= LONG_TEXT}
          render={() => (
            <CodeBlock code={output} label={`Result of ${name}`} wrap />
          )}
        />
      );
    }
    case "other":
      return (
        <Fold
          title={part.label}
          render={() => (
            <CodeBlock
              code={formatJsonPretty(part.value)}
              label={part.label}
              wrap
            />
          )}
        />
      );
  }
}

function Message({
  message,
  names,
}: {
  readonly message: ConversationMessage;
  readonly names: ReadonlyMap<string, string>;
}): React.JSX.Element {
  return (
    <article className="llm-message" data-role={message.role}>
      <h3>{message.role}</h3>
      {message.parts.length === 0 ? (
        <p className="llm-muted">Empty message</p>
      ) : null}
      {message.parts.map((part, index) => (
        // Archived messages never change order.
        <Part key={`${part.kind}-${String(index)}`} part={part} names={names} />
      ))}
    </article>
  );
}

function Messages({
  messages,
  names,
}: {
  readonly messages: readonly ConversationMessage[];
  readonly names: ReadonlyMap<string, string>;
}): React.JSX.Element {
  return (
    <>
      {messages.map((message, index) => (
        <Message
          key={`${message.role}-${String(index)}`}
          message={message}
          names={names}
        />
      ))}
    </>
  );
}

function RawBody({
  title,
  body,
}: {
  readonly title: string;
  readonly body: unknown;
}): React.JSX.Element {
  return (
    <Fold
      title={title}
      count="format not recognised"
      render={() => (
        <CodeBlock code={formatJsonPretty(body)} label={title} wrap />
      )}
    />
  );
}

/** What this turn added, then the answer. Resent history stays folded. */
export function ConversationViewer({
  requestBody,
  responseBody,
}: {
  readonly requestBody: unknown;
  readonly responseBody: unknown;
}): React.JSX.Element {
  if (requestBody === null && responseBody === null) {
    return <State kind="empty">No archived messages for this request.</State>;
  }
  const request = requestMessages(requestBody);
  const response = responseMessages(responseBody);
  const names = toolNames([...(request ?? []), ...(response ?? [])]);
  const { earlier, current } = splitTurn(request ?? []);
  return (
    <div className="llm-conversation">
      {earlier.length === 0 ? null : (
        <Fold
          title="Earlier context, sent again"
          count={`${formatInt(earlier.length)} messages`}
          render={() => <Messages messages={earlier} names={names} />}
        />
      )}
      {request === null ? (
        <RawBody title="Request body" body={requestBody} />
      ) : (
        <Messages messages={current} names={names} />
      )}
      <div className="llm-conversation-divider">
        <Chip severity="info">Response</Chip>
      </div>
      {response === null ? (
        <RawBody title="Response body" body={responseBody} />
      ) : (
        <Messages messages={response} names={names} />
      )}
    </div>
  );
}
