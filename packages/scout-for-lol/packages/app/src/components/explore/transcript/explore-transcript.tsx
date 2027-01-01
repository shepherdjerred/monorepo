import { memo, useState } from "react";
import { ToolPayloadContext } from "#src/lib/explore/tool-payload-context.ts";
import { Pencil } from "lucide-react";
import type {
  ExploreMessage,
  ExploreTraceEntry,
  ReportAiPreviewSummary,
  VisualizationSnapshot,
} from "@scout-for-lol/data";
import {
  Button,
  IconButton,
} from "@scout-for-lol/design-system/components/button";
import { Chip } from "@scout-for-lol/design-system/components/surfaces/chip";
import { Textarea } from "@scout-for-lol/design-system/components/textarea";
import { Disclosure } from "#src/components/explore/explore-disclosure.tsx";
import { ExploreIntentCards } from "#src/components/explore/intent/explore-intent-cards.tsx";
import { ExploreToolTrace } from "#src/components/explore/explore-tool-trace.tsx";
import { exploreAttachmentUrl } from "#src/lib/explore/explore-attachments.ts";
import { ExploreVersionSwitcher } from "#src/components/explore/explore-version-switcher.tsx";
import { ExploreProgress } from "#src/components/explore/transcript/explore-progress.tsx";
import { ExploreReply } from "#src/components/explore/transcript/explore-reply.tsx";
import { ExploreShareChip } from "#src/components/explore/explore-chat-actions.tsx";
import { MarkdownAnswer } from "#src/components/scoutql/markdown-answer.tsx";
import { AssistantTurn } from "#src/components/explore/transcript/explore-assistant-turn.tsx";

/**
 * Renders one path through an explore conversation.
 *
 * Used by both the live page and the read-only shared page, which is what
 * keeps a shared link looking like what the asker saw. The prose is the
 * answer; a chart or table is attached only when the agent opted in; the
 * ScoutQL and the tool trace are evidence, collapsed by default so they do
 * not compete with the answer.
 *
 * Actions are opt-in per callback, so the shared view gets the same rendering
 * with none of the controls simply by passing none of them. The turns are
 * memoized and the streaming turn renders in its own leaf, so a token
 * arriving re-renders one small component rather than every prior message.
 */
import type {
  ExploreChatActions,
  ExploreTranscriptActions,
} from "#src/components/explore/transcript/explore-transcript-actions.ts";

/** Stable identity so memoized turns don't re-render on the shared page. */
const EMPTY_ACTIONS: ExploreTranscriptActions = {};

export function ExploreTranscript(props: {
  messages: ExploreMessage[];
  /** Prose streaming in for a turn that has not been persisted yet. */
  pendingAnswer?: string | null;
  pendingQuestion?: string | null;
  activity?: string | null;
  /** The status describes a deliberate stop, not work still in flight. */
  stopping?: boolean;
  pendingTrace?: ExploreTraceEntry[];
  /**
   * The newest query result received while streaming. Kept on the API so a
   * reconnect still restores it, but not rendered — the agent decides whether
   * a chart or table belongs, and that only lands with the persisted message.
   */
  pendingPreview?: ReportAiPreviewSummary | null;
  pendingVisualization?: VisualizationSnapshot | null;
  /** True while a turn is running, so a trailing question is not "interrupted". */
  turnActive?: boolean;
  /** Owner-only raw tool payloads are never offered on the shared route. */
  showRawTrace?: boolean;
  allowIntentActions?: boolean;
  conversationId?: string | undefined;
  shareToken?: string | null;
  actions?: ExploreTranscriptActions;
  /** What can be done with the chat as a whole; absent when read only. */
  chat?: ExploreChatActions | undefined;
  hasError?: boolean;
}) {
  const actions = props.actions ?? EMPTY_ACTIONS;
  const turnActive = props.turnActive ?? false;
  const showRawTrace = props.showRawTrace ?? false;
  const allowIntentActions = props.allowIntentActions ?? false;
  const latestAnswerId = newestAnswerId(props.messages);
  const stranded = strandedQuestion(
    props.messages,
    turnActive || props.hasError === true,
  );
  return (
    <ToolPayloadContext.Provider
      value={
        props.conversationId === undefined
          ? null
          : {
              conversationId: props.conversationId,
              shareToken: props.shareToken ?? null,
            }
      }
    >
      <div role="log" aria-label="Conversation">
        {/* Spacing carries the grouping: an answer sits close to the question it
          belongs to, and the next exchange starts well clear of it. */}
        {props.messages.map((message) =>
          message.role === "user" ? (
            <div key={message.id} className="mt-12 first:mt-0">
              <UserTurn message={message} actions={actions} />
            </div>
          ) : (
            <div key={message.id} className="mt-7">
              <AssistantTurn
                message={message}
                actions={actions}
                chat={
                  message.id === latestAnswerId ? (props.chat ?? null) : null
                }
                showRawTrace={showRawTrace}
                allowIntentActions={allowIntentActions}
                showFollowUps={!turnActive && message === props.messages.at(-1)}
              />
            </div>
          ),
        )}

        {stranded !== null && (
          <div className="mt-7">
            <InterruptedTurn question={stranded} actions={actions} />
          </div>
        )}

        {latestAnswerId === null && <SharedNote chat={props.chat} />}

        <PendingTurn
          spaced={props.messages.length > 0}
          pendingQuestion={props.pendingQuestion ?? null}
          pendingAnswer={props.pendingAnswer ?? null}
          activity={props.activity ?? null}
          stopping={props.stopping ?? false}
          trace={props.pendingTrace ?? []}
          showRawTrace={showRawTrace}
          allowIntentActions={allowIntentActions}
        />
      </div>
    </ToolPayloadContext.Provider>
  );
}

function newestAnswerId(messages: ExploreMessage[]): string | null {
  return (
    messages.findLast((message) => message.role === "assistant")?.id ?? null
  );
}

/** A chat shared before it had an answer still says so, and can be unshared. */
function SharedNote(props: { chat: ExploreChatActions | undefined }) {
  return props.chat?.shared === true ? (
    <div className="mt-4 flex flex-wrap items-center gap-2">
      <ExploreShareChip chat={props.chat} />
      <Chip
        variant="ghost"
        disabled={props.chat.revoking}
        onClick={props.chat.onRevoke}
      >
        Stop sharing
      </Chip>
    </div>
  ) : null;
}

/**
 * The question a turn never answered, or null when there isn't one.
 *
 * A turn abandoned before it streamed any prose salvages nothing — that is
 * deliberate ("only a turn that said nothing salvages nothing"), so no refetch
 * will ever fill the gap. Without this the reader is left with their own
 * question, no answer, no error and no way forward, which reads as the page
 * being broken rather than as an interruption. Switching conversations
 * mid-turn is the ordinary way to reach it.
 */
export function strandedQuestion(
  messages: ExploreMessage[],
  /** A running turn or a shown error already accounts for the gap. */
  explained: boolean,
): ExploreMessage | null {
  if (explained) {
    return null;
  }
  const last = messages.at(-1);
  return last?.role === "user" ? last : null;
}

function InterruptedTurn(props: {
  question: ExploreMessage;
  actions: ExploreTranscriptActions;
}) {
  const retry = props.actions.onRetry;
  return (
    <ExploreReply>
      <p className="text-scout-subtle">
        This question was interrupted before it was answered.
      </p>
      {retry !== undefined && (
        <Chip
          onClick={() => {
            retry(props.question);
          }}
        >
          Answer it
        </Chip>
      )}
    </ExploreReply>
  );
}

/**
 * The streaming turn. Its own memoized leaf so per-token updates re-render
 * only this, and a live region so assistive tech announces the answer as it
 * arrives — the region stays mounted even when idle, because screen readers
 * only announce additions to a region they registered before content came.
 */
const PendingTurn = memo(function PendingTurnView(props: {
  pendingQuestion: string | null;
  pendingAnswer: string | null;
  activity: string | null;
  stopping: boolean;
  trace: ExploreTraceEntry[];
  showRawTrace: boolean;
  allowIntentActions: boolean;
  spaced: boolean;
}) {
  /**
   * The status line describes work in flight, so it goes away once prose is
   * arriving — the answer itself is then the progress.
   *
   * Without this the last tool's completion message ("Got results.") keeps
   * pulsing and counting for the whole of answer generation, presenting a
   * finished step as ongoing work and timing it from the wrong moment.
   *
   * Stopping is the exception, and the reason this is not simply "hide it once
   * there is prose": a stop only ever salvages a turn that already streamed
   * something, so "Stopped — saving the partial answer…" arrives precisely
   * when prose exists. Hiding it there leaves the reader watching a frozen
   * answer with nothing to say the stop is still landing.
   */
  const prose = props.pendingAnswer;
  const showProgress = prose === null || props.stopping;
  const activity = showProgress ? props.activity : null;
  const working = props.activity !== null || props.trace.length > 0;
  return (
    <div aria-live="polite">
      {props.pendingQuestion !== null && (
        <div className={props.spaced ? "mt-12" : undefined}>
          <UserBubble content={props.pendingQuestion} />
        </div>
      )}
      {(working || prose !== null) && (
        <div className="mt-7">
          <ExploreReply working>
            {prose !== null && <MarkdownAnswer>{prose}</MarkdownAnswer>}
            {props.allowIntentActions && (
              <ExploreIntentCards trace={props.trace} />
            )}
            {/* A query result is not shown here. The agent decides whether a
                chart or table belongs on the turn, and that decision only
                lands with the persisted message. */}
            {showProgress && (
              <ExploreProgress
                trace={props.trace}
                activity={activity}
                stopping={props.stopping}
              />
            )}
            {props.trace.length > 0 && (
              <Disclosure label={`Steps (${String(props.trace.length)})`}>
                <ExploreToolTrace
                  trace={props.trace}
                  showRaw={props.showRawTrace}
                  live
                />
              </Disclosure>
            )}
          </ExploreReply>
        </div>
      )}
    </div>
  );
});

function UserBubble(props: { content: string; beside?: React.ReactNode }) {
  return (
    <div className="flex w-full items-center justify-end gap-1">
      {props.beside}
      <p className="max-w-[85%] sm:max-w-[80%] rounded-[1.625rem_1.625rem_0.5rem_1.625rem] bg-[var(--scout-brand-soft)] px-5 py-3.5 text-[1.0625rem] leading-normal [overflow-wrap:anywhere] whitespace-pre-wrap">
        {props.content}
      </p>
    </div>
  );
}

const UserTurn = memo(function UserTurnView(props: {
  message: ExploreMessage;
  actions: ExploreTranscriptActions;
}) {
  const { message, actions } = props;
  const [editing, setEditing] = useState(false);
  // Keyed on message.content so a late-arriving refetch resets any stale draft.
  const [draftState, setDraftState] = useState({
    base: message.content,
    value: message.content,
  });
  const draft =
    draftState.base === message.content ? draftState.value : message.content;

  if (editing) {
    return (
      <div className="space-y-2">
        <Textarea
          name="editQuestion"
          aria-label="Edit question"
          value={draft}
          rows={3}
          onChange={(event) => {
            setDraftState({ base: message.content, value: event.target.value });
          }}
        />
        <div className="flex justify-end gap-2">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setDraftState({ base: message.content, value: message.content });
              setEditing(false);
            }}
          >
            Cancel
          </Button>
          <Button
            size="sm"
            disabled={draft.trim().length === 0}
            onClick={() => {
              setEditing(false);
              actions.onEdit?.(message, draft.trim());
            }}
          >
            Ask again
          </Button>
        </div>
      </div>
    );
  }

  return (
    // `group` + focus-within, not hover alone: the controls must still be
    // reachable by keyboard. Previously the pencil sat permanently in its own
    // band of empty space under every question, reading as a stray element.
    <div className="group flex flex-col items-end gap-1">
      {message.attachments.length > 0 && (
        <ul className="flex flex-wrap justify-end gap-2" aria-label="Images">
          {message.attachments.map((attachment, index) => (
            <li key={attachment.id}>
              <a
                href={exploreAttachmentUrl(attachment)}
                target="_blank"
                rel="noreferrer"
                className="block overflow-hidden rounded-xl border border-scout-border"
              >
                <img
                  src={exploreAttachmentUrl(attachment)}
                  alt={`Attachment ${String(index + 1)}`}
                  loading="lazy"
                  className="max-h-48 max-w-64 object-contain"
                />
              </a>
            </li>
          ))}
        </ul>
      )}
      <UserBubble
        content={message.content}
        beside={
          // An edited question cannot carry its images yet, so a question
          // with images is re-asked rather than edited.
          actions.onEdit !== undefined && message.attachments.length === 0 ? (
            <span className="opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100 pointer-coarse:opacity-100">
              <IconButton
                label="Edit this question"
                size="icon-sm"
                variant="ghost"
                title="Edit this question"
                className="text-scout-subtle"
                onClick={() => {
                  setEditing(true);
                }}
              >
                <Pencil className="size-3.5" />
              </IconButton>
            </span>
          ) : null
        }
      />
      {/* Always visible: it is the only signal that other versions of this
          question exist, so hiding it until hover would hide the feature. */}
      <ExploreVersionSwitcher
        message={message}
        onSelectVersion={actions.onSelectVersion}
      />
    </div>
  );
});
