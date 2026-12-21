import { AssistantTurnChoices } from "#src/components/explore/transcript/explore-coach-options.tsx";
import { PostToDiscordButton } from "#src/components/explore/transcript/explore-post-to-discord.tsx";
import { memo, useContext, useEffect, useState } from "react";
import {
  Check,
  Copy,
  Maximize2,
  MoreHorizontal,
  RefreshCw,
} from "lucide-react";
import type { ExploreMessage } from "@scout-for-lol/data";
import { Button } from "@scout-for-lol/design-system/components/button";
import { Disclosure } from "#src/components/explore/explore-disclosure.tsx";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@scout-for-lol/design-system/components/overlays/dropdown-menu";
import { ToolPayloadContext } from "#src/lib/explore/tool-payload-context.ts";
import { MarkdownAnswer } from "#src/components/scoutql/markdown-answer.tsx";
import { ExploreToolTrace } from "#src/components/explore/explore-tool-trace.tsx";
import { ExploreIntentCards } from "#src/components/explore/intent/explore-intent-cards.tsx";
import { ExploreMatchCards } from "#src/components/explore/explore-match-cards.tsx";
import { ExploreLoadoutCards } from "#src/components/explore/explore-loadout-cards.tsx";
import { ExploreVersionSwitcher } from "#src/components/explore/explore-version-switcher.tsx";
import { ScoutQlCode } from "#src/components/scoutql/scoutql-code.tsx";
import {
  ExploreVisualResult,
  exploreVisualResultHasContent,
} from "#src/components/explore/explore-visual-result.tsx";
import {
  ExploreArtifactDialog,
  type ExploreArtifact,
} from "#src/components/explore/explore-artifact-dialog.tsx";
import type { ExploreTranscriptActions } from "#src/components/explore/transcript/explore-transcript-actions.ts";

const TIME_FULL = new Intl.DateTimeFormat("en-US", {
  dateStyle: "medium",
  timeStyle: "short",
});
const TIME_SHORT = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

function AssistantTurnActionBar(props: {
  readonly message: ExploreMessage;
  readonly actions: ExploreTranscriptActions;
  readonly copied: boolean;
  readonly onCopy: () => void;
  readonly onExpand: (() => void) | null;
  readonly conversationId: string | null;
}) {
  const { message, actions, copied, onCopy } = props;
  return (
    <div className="flex items-center gap-1 pt-1 text-scout-subtle">
      <time
        dateTime={message.createdAt}
        title={TIME_FULL.format(new Date(message.createdAt))}
        className="sr-only"
      >
        {TIME_SHORT.format(new Date(message.createdAt))}
      </time>
      <ExploreVersionSwitcher
        message={message}
        onSelectVersion={actions.onSelectVersion}
      />
      {props.onExpand !== null && (
        <Button
          variant="ghost"
          size="icon-sm"
          className="size-7 text-scout-subtle hover:text-scout-ink"
          aria-label="Expand result"
          title="Expand result"
          onClick={props.onExpand}
        >
          <Maximize2 className="size-3.5" />
        </Button>
      )}
      <Button
        variant="ghost"
        size="icon-sm"
        className="size-7 text-scout-subtle hover:text-scout-ink"
        aria-label={copied ? "Copied" : "Copy"}
        title={copied ? "Copied" : "Copy"}
        onClick={onCopy}
      >
        {copied ? (
          <Check className="size-3.5 text-scout-success" />
        ) : (
          <Copy className="size-3.5" />
        )}
      </Button>
      {actions.onRegenerate !== undefined && (
        <Button
          variant="ghost"
          size="icon-sm"
          className="size-7 text-scout-subtle hover:text-scout-ink"
          aria-label="Answer again"
          title="Answer again"
          onClick={() => {
            actions.onRegenerate?.(message);
          }}
        >
          <RefreshCw className="size-3.5" />
        </Button>
      )}
      {props.conversationId !== null && (
        <PostToDiscordButton
          conversationId={props.conversationId}
          answerId={message.id}
        />
      )}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="icon-sm"
            className="size-7 text-scout-subtle hover:text-scout-ink"
            aria-label="More options"
            title="More options"
          >
            <MoreHorizontal className="size-3.5" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="min-w-44">
          <DropdownMenuLabel className="px-2 py-1 text-xs font-normal text-scout-subtle">
            <time dateTime={message.createdAt}>
              {TIME_FULL.format(new Date(message.createdAt))}
            </time>
          </DropdownMenuLabel>
          <DropdownMenuSeparator />
          <DropdownMenuItem className="gap-2 text-xs" onClick={onCopy}>
            <Copy className="size-3.5" />
            Copy
          </DropdownMenuItem>
          {actions.onRegenerate !== undefined && (
            <DropdownMenuItem
              className="gap-2 text-xs"
              onClick={() => {
                actions.onRegenerate?.(message);
              }}
            >
              <RefreshCw className="size-3.5" />
              Answer again
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

function evidenceLabel(queryText: string | null, traceLength: number): string {
  if (queryText !== null && traceLength > 0) {
    return `ScoutQL query & Steps (${String(traceLength)})`;
  }
  return queryText === null
    ? `Steps (${String(traceLength)})`
    : "ScoutQL query";
}

function AssistantTurnEvidence(props: {
  readonly message: ExploreMessage;
  readonly showRawTrace: boolean;
}) {
  const { message, showRawTrace } = props;
  if (message.queryText === null && message.trace.length === 0) {
    return null;
  }
  return (
    <Disclosure label={evidenceLabel(message.queryText, message.trace.length)}>
      <div className="space-y-3 pt-1">
        {message.queryText !== null && (
          <div className="space-y-1">
            {message.trace.length > 0 && (
              <h4 className="text-xs font-medium text-scout-subtle">
                ScoutQL query
              </h4>
            )}
            <ScoutQlCode queryText={message.queryText} />
          </div>
        )}
        {message.trace.length > 0 && (
          <div className="space-y-1">
            {message.queryText !== null && (
              <h4 className="text-xs font-medium text-scout-subtle">
                Steps ({String(message.trace.length)})
              </h4>
            )}
            <ExploreToolTrace trace={message.trace} showRaw={showRawTrace} />
          </div>
        )}
      </div>
    </Disclosure>
  );
}

export const AssistantTurn = memo(function AssistantTurnView(props: {
  readonly message: ExploreMessage;
  readonly actions: ExploreTranscriptActions;
  readonly showRawTrace: boolean;
  readonly allowIntentActions?: boolean;
  readonly showFollowUps: boolean;
}) {
  const { message, actions } = props;
  const toolPayloadContext = useContext(ToolPayloadContext);
  const interactiveConversationId =
    props.allowIntentActions === true && toolPayloadContext?.shareToken === null
      ? toolPayloadContext.conversationId
      : null;
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => {
      setCopied(false);
    }, 2000);
    return () => {
      clearTimeout(timer);
    };
  }, [copied]);

  const handleCopy = () => {
    void navigator.clipboard.writeText(message.content);
    setCopied(true);
  };

  // Offered only when there is something to expand, judged by the same
  // predicate the renderer uses. A turn answered from the transcript has no
  // result; and every executed query carries a visualization snapshot even
  // when it is a table or returned no rows, so asking "is there a
  // visualization" would offer a button onto a blank dialog.
  const hasResult = exploreVisualResultHasContent(
    message.preview,
    message.visualization,
  );
  const [expanded, setExpanded] = useState<ExploreArtifact | null>(null);

  return (
    <div className="space-y-3">
      <MarkdownAnswer inlineEntities={message.inlineEntities}>
        {message.content}
      </MarkdownAnswer>
      {message.generation != null && (
        <p className="text-xs text-scout-subtle">
          {message.generation.model === "gpt-6.1-sol"
            ? "GPT-6.1 Sol"
            : message.generation.model === "gpt-6-luna"
              ? "GPT-6 Luna"
              : message.generation.model}{" "}
          · {message.generation.reasoningEffort === "low" ? "Low" : "High"}{" "}
          reasoning
        </p>
      )}

      <ExploreMatchCards cards={message.matchCards} />
      <ExploreLoadoutCards cards={message.loadoutCards} />

      {props.allowIntentActions === true && (
        <ExploreIntentCards trace={message.trace} />
      )}

      <ExploreVisualResult
        preview={message.preview}
        visualization={message.visualization}
        onFollowUp={actions.onFollowUp}
      />

      {message.caveats.length > 0 && (
        <ul className="space-y-1 rounded-md border-l-2 border-scout-border bg-scout-surface py-2 pr-3 pl-3 text-xs">
          {message.caveats.map((caveat) => (
            <li key={caveat}>{caveat}</li>
          ))}
        </ul>
      )}

      <AssistantTurnActionBar
        message={message}
        actions={actions}
        copied={copied}
        onCopy={handleCopy}
        conversationId={interactiveConversationId}
        onExpand={
          hasResult
            ? () => {
                setExpanded({
                  title: message.queryText === null ? "Result" : "Query result",
                  preview: message.preview,
                  visualization: message.visualization,
                });
              }
            : null
        }
      />

      <ExploreArtifactDialog
        artifact={expanded}
        onClose={() => {
          setExpanded(null);
        }}
      />

      <AssistantTurnEvidence
        message={message}
        showRawTrace={props.showRawTrace}
      />

      <AssistantTurnChoices
        message={message}
        onFollowUp={props.showFollowUps ? actions.onFollowUp : undefined}
      />
    </div>
  );
});
