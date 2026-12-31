import { memo, useContext, useEffect, useState } from "react";
import {
  Check,
  Copy,
  Download,
  Link2Off,
  Maximize2,
  MoreHorizontal,
  RefreshCw,
} from "lucide-react";
import type { ExploreMessage } from "@scout-for-lol/data";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@scout-for-lol/design-system/components/collapsible";
import { Chip } from "@scout-for-lol/design-system/components/surfaces/chip";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@scout-for-lol/design-system/components/overlays/dropdown-menu";
import { AssistantTurnChoices } from "#src/components/explore/transcript/explore-coach-options.tsx";
import { PostToDiscordButton } from "#src/components/explore/transcript/explore-post-to-discord.tsx";
import { ExploreShareChip } from "#src/components/explore/explore-chat-actions.tsx";
import { ExploreReply } from "#src/components/explore/transcript/explore-reply.tsx";
import { intentCardsFromTrace } from "#src/lib/explore/explore-intent-cards.ts";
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
import type {
  ExploreChatActions,
  ExploreTranscriptActions,
} from "#src/components/explore/transcript/explore-transcript-actions.ts";

const TIME_FULL = new Intl.DateTimeFormat("en-US", {
  dateStyle: "medium",
  timeStyle: "short",
});

/** What a reader of a ranked answer sends to have it every week. */
const WEEKLY_REQUEST = "Make this a weekly report";

const MENU_ITEM = "gap-2 text-sm";

function AssistantTurnMenu(props: {
  readonly message: ExploreMessage;
  readonly actions: ExploreTranscriptActions;
  readonly chat: ExploreChatActions | null;
  readonly copied: boolean;
  readonly onCopy: () => void;
  readonly onExpand: (() => void) | null;
}) {
  const { message, actions, chat, copied } = props;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Chip
          variant="ghost"
          className="!w-10 justify-center !px-0 max-sm:!w-11"
          aria-label={copied ? "Copied" : "More options"}
        >
          {copied ? (
            <Check className="size-4" aria-hidden="true" />
          ) : (
            <MoreHorizontal className="size-4" aria-hidden="true" />
          )}
        </Chip>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="min-w-48">
        <DropdownMenuLabel className="px-2 py-1 text-xs font-normal text-scout-subtle">
          <time dateTime={message.createdAt}>
            {TIME_FULL.format(new Date(message.createdAt))}
          </time>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem className={MENU_ITEM} onSelect={props.onCopy}>
          <Copy className="size-4" />
          Copy
        </DropdownMenuItem>
        {actions.onRegenerate !== undefined && (
          <DropdownMenuItem
            className={MENU_ITEM}
            onSelect={() => {
              actions.onRegenerate?.(message);
            }}
          >
            <RefreshCw className="size-4" />
            Answer again
          </DropdownMenuItem>
        )}
        {props.onExpand !== null && (
          <DropdownMenuItem className={MENU_ITEM} onSelect={props.onExpand}>
            <Maximize2 className="size-4" />
            Expand result
          </DropdownMenuItem>
        )}
        {chat !== null && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem className={MENU_ITEM} onSelect={chat.onExport}>
              <Download className="size-4" />
              Download chat
            </DropdownMenuItem>
            {chat.shared && (
              <DropdownMenuItem
                className={MENU_ITEM}
                disabled={chat.revoking}
                onSelect={chat.onRevoke}
              >
                <Link2Off className="size-4" />
                Stop sharing
              </DropdownMenuItem>
            )}
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function modelText(generation: ExploreMessage["generation"]): string | null {
  if (generation === null || generation === undefined) return null;
  const model =
    generation.model === "gpt-6.1-sol"
      ? "GPT-6.1 Sol"
      : generation.model === "gpt-6-luna"
        ? "GPT-6 Luna"
        : generation.model;
  return `${model} · ${generation.reasoningEffort === "low" ? "Low" : "High"} reasoning`;
}

function hasEvidence(message: ExploreMessage): boolean {
  return (
    message.queryText !== null ||
    message.trace.length > 0 ||
    modelText(message.generation) !== null
  );
}

function AssistantTurnEvidence(props: {
  readonly message: ExploreMessage;
  readonly showRawTrace: boolean;
}) {
  const { message, showRawTrace } = props;
  const model = modelText(message.generation);
  const heading = "text-sm font-semibold text-scout-subtle";
  return (
    <div className="space-y-4 pt-4">
      {message.queryText !== null && (
        <div className="space-y-1.5">
          <h3 className={heading}>ScoutQL query</h3>
          <ScoutQlCode queryText={message.queryText} />
        </div>
      )}
      {message.trace.length > 0 && (
        <div className="space-y-1.5">
          <h3 className={heading}>Steps ({String(message.trace.length)})</h3>
          <ExploreToolTrace trace={message.trace} showRaw={showRawTrace} />
        </div>
      )}
      {model !== null && <p className="text-sm text-scout-subtle">{model}</p>}
    </div>
  );
}

/** Whether this answer could be sent every week to a server it was about. */
function canGoWeekly(
  message: ExploreMessage,
  chat: ExploreChatActions | null,
): boolean {
  return (
    chat !== null &&
    message.queryText !== null &&
    // Something it prepared, such as a weekly report, is not an answer.
    intentCardsFromTrace(message.trace).length === 0 &&
    message.guildIds.some((guildId) => chat.reportGuildIds.has(guildId))
  );
}

export const AssistantTurn = memo(function AssistantTurnView(props: {
  readonly message: ExploreMessage;
  readonly actions: ExploreTranscriptActions;
  /** The chat's own actions; only its latest answer carries them. */
  readonly chat?: ExploreChatActions | null;
  readonly showRawTrace: boolean;
  readonly allowIntentActions?: boolean;
  readonly showFollowUps: boolean;
}) {
  const { message, actions, chat = null } = props;
  const toolPayloadContext = useContext(ToolPayloadContext);
  const interactiveConversationId =
    props.allowIntentActions === true && toolPayloadContext?.shareToken === null
      ? toolPayloadContext.conversationId
      : null;
  const onFollowUp = props.showFollowUps ? actions.onFollowUp : undefined;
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
  // predicate the renderer uses: every executed query carries a visualization
  // snapshot, even when it returned no rows.
  const hasResult = exploreVisualResultHasContent(
    message.preview,
    message.visualization,
  );
  const [expanded, setExpanded] = useState<ExploreArtifact | null>(null);

  return (
    <ExploreReply>
      <MarkdownAnswer inlineEntities={message.inlineEntities}>
        {message.content}
      </MarkdownAnswer>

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
        <ul className="space-y-1 text-[0.9375rem] text-scout-subtle">
          {message.caveats.map((caveat) => (
            <li key={caveat}>{caveat}</li>
          ))}
        </ul>
      )}

      <Collapsible>
        <div className="flex flex-wrap items-center gap-2">
          <time dateTime={message.createdAt} className="scout-sr-only">
            {TIME_FULL.format(new Date(message.createdAt))}
          </time>
          <ExploreVersionSwitcher
            message={message}
            onSelectVersion={actions.onSelectVersion}
          />
          {chat !== null && <ExploreShareChip chat={chat} />}
          {interactiveConversationId !== null && (
            <PostToDiscordButton
              conversationId={interactiveConversationId}
              answerId={message.id}
            />
          )}
          {onFollowUp !== undefined && canGoWeekly(message, chat) && (
            <Chip
              onClick={() => {
                onFollowUp(WEEKLY_REQUEST);
              }}
            >
              Make it weekly
            </Chip>
          )}
          {hasEvidence(message) && (
            <CollapsibleTrigger asChild>
              <Chip variant="ghost">How it&apos;s worked out</Chip>
            </CollapsibleTrigger>
          )}
          <AssistantTurnMenu
            message={message}
            actions={actions}
            chat={chat}
            copied={copied}
            onCopy={handleCopy}
            onExpand={
              hasResult
                ? () => {
                    setExpanded({
                      title:
                        message.queryText === null ? "Result" : "Query result",
                      preview: message.preview,
                      visualization: message.visualization,
                    });
                  }
                : null
            }
          />
          <span role="status" className="sr-only">
            {copied ? "Copied" : ""}
          </span>
        </div>
        <CollapsibleContent>
          <AssistantTurnEvidence
            message={message}
            showRawTrace={props.showRawTrace}
          />
        </CollapsibleContent>
      </Collapsible>

      <ExploreArtifactDialog
        artifact={expanded}
        onClose={() => {
          setExpanded(null);
        }}
      />

      <AssistantTurnChoices message={message} onFollowUp={onFollowUp} />
    </ExploreReply>
  );
});
