import { useMemo, type ReactNode } from "react";
import { ArrowDown, Mic } from "lucide-react";
import type { ExploreMessage } from "@scout-for-lol/data";
import { Chip } from "@scout-for-lol/design-system/components/surfaces/chip";
import { SectionSkeleton } from "#src/components/chrome/section-skeleton.tsx";
import { ExploreNavigationSection } from "#src/components/explore/explore-navigation-section.tsx";
import { ExploreTranscript } from "#src/components/explore/transcript/explore-transcript.tsx";
import type {
  ExploreChatActions,
  ExploreTranscriptActions,
} from "#src/components/explore/transcript/explore-transcript-actions.ts";
import { useKeyboardInset } from "#src/hooks/use-keyboard-inset.ts";
import { usePinnedScroll } from "#src/hooks/use-pinned-scroll.ts";
import {
  visiblePending,
  type ExplorePendingTurn,
} from "#src/lib/explore/explore-turn-state.ts";

/** The chats, the open one, and the ask box that stays at the bottom. */
export function ExploreThread(props: {
  readonly conversationId: string | null;
  readonly title: string;
  readonly voice: boolean;
  readonly loading: boolean;
  readonly messages: ExploreMessage[];
  readonly pendingTurn: ExplorePendingTurn | null;
  readonly turnActive: boolean;
  readonly actions: ExploreTranscriptActions;
  readonly chat: ExploreChatActions | undefined;
  readonly error: ReactNode;
  readonly shareLink: ReactNode;
  readonly composer: ReactNode;
  readonly onOpenChats: () => void;
  readonly onNew: () => void;
}) {
  const { conversationId, messages, pendingTurn } = props;
  // Memoized because `visiblePending` returns fresh literals — `trace: []`
  // among them — on every call, and `usePinnedScroll` follows the stream by
  // its identity. Unmemoized the page scrolled itself to the bottom on every
  // render, including the ones that hook causes when the reader crosses the
  // pinned threshold, with no turn streaming.
  const pending = useMemo(
    () => visiblePending(pendingTurn, conversationId, messages),
    [pendingTurn, conversationId, messages],
  );
  const { pendingAnswer, activity, trace } = pending;
  const { pinned, scrollToBottom } = usePinnedScroll(pending);
  const keyboard = useKeyboardInset();

  return (
    <div className="neutral-lines min-[1100px]:grid min-[1100px]:grid-cols-[16.875rem_minmax(0,1fr)]">
      <aside
        aria-label="Chats"
        className="sticky top-16 hidden h-[calc(100dvh-4rem)] self-start border-r border-scout-border px-4 pt-6 min-[1100px]:block"
      >
        <ExploreNavigationSection activeId={conversationId} />
      </aside>

      <div className="mx-auto flex min-h-[calc(100dvh-4rem)] w-full max-w-[824px] flex-col px-4 pt-4 sm:px-8 min-[1100px]:pt-9">
        <h1 className="scout-sr-only">{props.title}</h1>
        <div className="mb-6 flex flex-wrap items-center gap-2 empty:hidden min-[1100px]:mb-4">
          <Chip className="min-[1100px]:!hidden" onClick={props.onOpenChats}>
            Chats
          </Chip>
          <Chip
            variant="ghost"
            className="min-[1100px]:!hidden"
            onClick={props.onNew}
          >
            New chat
          </Chip>
          {props.voice && (
            <span className="inline-flex items-center gap-1.5 px-1 text-[0.9375rem] font-semibold text-scout-subtle">
              <Mic className="size-4" aria-hidden="true" />
              Voice
            </span>
          )}
        </div>

        {/* The bottom space lets the last row scroll clear of the round button. */}
        <div className="flex-1 space-y-6 pb-8 min-[1100px]:pb-2">
          {props.loading ? (
            <SectionSkeleton />
          ) : (
            <ExploreTranscript
              messages={messages}
              pendingQuestion={pending.pendingQuestion}
              pendingAnswer={pendingAnswer}
              activity={activity}
              stopping={pending.stopping}
              pendingTrace={trace}
              pendingPreview={pending.preview}
              pendingVisualization={pending.visualization}
              turnActive={props.turnActive}
              showRawTrace
              allowIntentActions
              conversationId={conversationId ?? undefined}
              actions={props.actions}
              chat={props.chat}
              hasError={props.error !== null}
            />
          )}
          {props.error}
          {props.shareLink}
        </div>

        {/* `explore-composer-fade` carries the gradient (see global.css for why
            it is not built from `from-*`/`to-*`), so the chat stays readable
            behind the box. */}
        <div
          className="explore-composer-fade pointer-events-none sticky bottom-0 -mx-1 px-1 pt-8 pb-4 sm:pb-6"
          style={{ bottom: `${String(keyboard)}px` }}
        >
          <JumpToLatest pinned={pinned} onClick={scrollToBottom} />
          <div className="pointer-events-auto">{props.composer}</div>
        </div>
      </div>
    </div>
  );
}

/**
 * Only while the reader is away from the bottom. Absolutely positioned: in
 * flow it changed the page's height as it came and went, exactly when the
 * reader was scrolling near the bottom, and moved the page under them. A narrow
 * page has only the arrow, at the edge, so it does not cover the reply.
 */
function JumpToLatest(props: { pinned: boolean; onClick: () => void }) {
  if (props.pinned) return null;
  return (
    <div className="absolute -right-1.5 -top-5 flex min-[1100px]:inset-x-0 min-[1100px]:-top-4 min-[1100px]:justify-center">
      <Chip
        variant="float"
        aria-label="Jump to latest"
        className="pointer-events-auto max-[1100px]:!size-11 max-[1100px]:justify-center max-[1100px]:!p-0"
        onClick={props.onClick}
      >
        <ArrowDown className="size-4 max-[1100px]:size-5" aria-hidden="true" />
        <span className="max-[1100px]:hidden">Jump to latest</span>
      </Chip>
    </div>
  );
}
