import { useMemo, useState, type ReactNode } from "react";
import { Navigate } from "react-router";
import { PageState } from "@scout-for-lol/design-system/domain/profile/page-states";
import { Chip } from "@scout-for-lol/design-system/components/surfaces/chip";
import { SectionSkeleton } from "#src/components/chrome/section-skeleton.tsx";
import { ExploreChatsSheet } from "#src/components/explore/page/explore-chats-sheet.tsx";
import { ExploreComposer } from "#src/components/explore/explore-composer.tsx";
import { ExploreLanding } from "#src/components/explore/page/explore-landing.tsx";
import { ExploreQuota } from "#src/components/explore/explore-quota.tsx";
import { ExploreShareRow } from "#src/components/explore/explore-share.tsx";
import { ExploreThread } from "#src/components/explore/page/explore-thread.tsx";
import { ExploreModelControls } from "#src/components/explore/inspection/explore-model-controls.tsx";
import { ExploreErrorBanner } from "#src/components/explore/transcript/explore-error-banner.tsx";
import type { ExploreTranscriptActions } from "#src/components/explore/transcript/explore-transcript-actions.ts";
import { ServersUnavailable } from "#src/components/servers-unavailable.tsx";
import { useArrivingExploreDraft } from "#src/hooks/use-explore-drafts.ts";
import { atExploreLanding } from "#src/lib/explore/explore-turn-state.ts";
import { refusalText } from "#src/lib/query/access-refusal.ts";
import { useExplorePage } from "#src/routes/explore-page-state.ts";

const STATE_CLASS = "mx-auto w-full max-w-[1128px] px-4 py-6 sm:px-8 sm:py-8";

/** Explore: ask questions of every match Scout has ingested. */
export function Explore() {
  const page = useExplorePage();
  const [chatsOpen, setChatsOpen] = useState(false);
  const { conversationId, conversation, turn } = page;
  const arrivingDraft = useArrivingExploreDraft(conversationId);
  const { ask, selectVersion, messageActions } = turn;
  // Memoized: the turns in a chat redraw when these change.
  const actions = useMemo<ExploreTranscriptActions>(
    () => ({
      ...messageActions,
      onFollowUp: (question) => {
        void ask(question);
      },
      onSelectVersion: (messageId) => {
        void selectVersion(messageId);
      },
    }),
    [ask, selectVersion, messageActions],
  );

  const closed = closedPage(page);
  if (closed !== null) return <div className={STATE_CLASS}>{closed}</div>;

  const landing = atExploreLanding({
    conversationId,
    messageCount: conversation.messages.length,
    pendingTurn: turn.pending,
  });

  // The ask box and what belongs with it, the same in both views.
  const composer = (
    <>
      <ServersUnavailable servers={page.servers} spaced />
      <ExploreComposer
        active={turn.pending !== null}
        disabled={turn.discovering}
        restoredDraft={turn.restoredDraft}
        arrivingDraft={arrivingDraft}
        onAsk={ask}
        onStop={turn.stop}
        placeholder={landing ? "Who should I duo with?" : "Ask something else"}
        settings={<ExploreModelControls {...page.model} />}
      />
      <ExploreQuota quota={page.quota} spending={page.model.spending} />
    </>
  );
  const error =
    turn.error === null ? null : (
      <ExploreErrorBanner
        pageError={turn.error}
        conversationId={conversationId}
        runId={turn.pending?.runId}
        retryTargetId={turn.retryTargetId}
        executedSteps={turn.pending?.trace.length ?? 0}
        onRetry={
          turn.canRetry
            ? () => {
                void turn.retry();
              }
            : undefined
        }
        onDismiss={() => {
          turn.dismiss();
          // The button that had focus is gone with the banner.
          document.querySelector<HTMLElement>("#explore-question")?.focus();
        }}
      />
    );
  const { share } = page;

  return (
    <>
      {/* Replace, not push: the blank page should not be a Back stop in the
          middle of a chat. */}
      {turn.startedConversationId !== null && (
        <Navigate to={`/explore/${turn.startedConversationId}`} replace />
      )}
      {landing ? (
        <ExploreLanding
          composer={composer}
          error={error}
          disabled={turn.active}
          onAsk={(question) => {
            void ask(question);
          }}
          onSeeAll={() => {
            setChatsOpen(true);
          }}
        />
      ) : (
        <ExploreThread
          conversationId={conversationId}
          title={conversation.title}
          voice={conversation.voice}
          loading={conversation.loading}
          messages={conversation.messages}
          pendingTurn={turn.pending}
          turnActive={turn.active}
          actions={actions}
          chat={page.chat}
          error={error}
          shareLink={
            share.showShareLink && share.shareLink !== null ? (
              <ExploreShareRow
                shareLink={share.shareLink}
                copied={share.copied}
              />
            ) : null
          }
          composer={composer}
          onOpenChats={() => {
            setChatsOpen(true);
          }}
          onNew={() => {
            void page.startNew();
          }}
        />
      )}
      <ExploreChatsSheet
        open={chatsOpen}
        onOpenChange={setChatsOpen}
        activeId={conversationId}
      />
    </>
  );
}

/** What stands in for the page when there is nothing to ask or show. */
function closedPage(page: ReturnType<typeof useExplorePage>): ReactNode {
  const { conversation } = page;
  if (page.status.status === "loading") {
    return <SectionSkeleton />;
  }

  // `strict` turns a failed transcript refetch into an error, and the page
  // would otherwise read that as a new chat and show an empty composer.
  if (conversation.failed !== null) {
    return (
      <PageState
        id="explore-state"
        kind="unavailable"
        level={1}
        title="This chat couldn't load"
        detail={conversation.failed}
        actions={
          <>
            <Chip
              onClick={() => {
                void conversation.retry();
              }}
            >
              Retry
            </Chip>
            <Chip
              variant="ghost"
              onClick={() => {
                void page.startNew();
              }}
            >
              New chat
            </Chip>
          </>
        }
      />
    );
  }

  if (page.status.status === "error") {
    // A failed availability check is not a denial — say so, and offer the
    // narrow retry (just this query) rather than a whole-page reload.
    return (
      <PageState
        id="explore-state"
        kind="unavailable"
        level={1}
        title="Explore couldn't load"
        actions={
          <Chip
            onClick={() => {
              void page.retryStatus();
            }}
          >
            Retry
          </Chip>
        }
      />
    );
  }

  if (!page.enabled) {
    const { refusal } = page;
    return (
      <PageState
        id="explore-state"
        kind="unavailable"
        level={1}
        title={
          refusal === null
            ? "Explore isn't available on your account yet"
            : "Explore isn't available yet"
        }
        {...(refusal === null ? {} : { detail: refusalText(refusal) })}
      />
    );
  }
  return null;
}
