import type { ReactNode } from "react";
import type { ExploreTranscript as Transcript } from "@scout-for-lol/data";
import { Chip } from "@scout-for-lol/design-system/components/surfaces/chip";
import { PageTitle } from "@scout-for-lol/design-system/domain/page/page-title";
import {
  PageLoading,
  PageState,
} from "@scout-for-lol/design-system/domain/profile/page-states";
import { ExploreTranscript } from "#src/components/explore/transcript/explore-transcript.tsx";
import { useSpaLink } from "#src/hooks/use-spa-link.ts";

/** The link has not answered yet, cannot be read, or opened a chat. */
export type SharedChatState =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; transcript: Transcript };

const ASKED_ON = new Intl.DateTimeFormat("en-US", {
  dateStyle: "medium",
  timeZone: "UTC",
});

/** "Asked Aug 14, 2026": the answers are as old as the last turn shared. */
function askedOn(transcript: Transcript): string {
  const last = transcript.messages.at(-1);
  return `Asked ${ASKED_ON.format(new Date(last?.createdAt ?? transcript.conversation.createdAt))}`;
}

/** A chat someone shared, for a reader who may have no Scout account. */
export function ExploreSharedPage(props: {
  readonly state: SharedChatState;
  readonly shareToken: string | null;
}) {
  const { state } = props;
  switch (state.status) {
    case "loading": {
      return (
        <SharedColumn>
          <PageLoading label="Loading the chat" />
        </SharedColumn>
      );
    }
    case "error": {
      return (
        <SharedColumn>
          <PageState
            id="shared-chat-unavailable"
            kind="unavailable"
            level={1}
            title="This chat isn't available"
            detail={state.message}
            actions={<OpenExplore />}
          />
        </SharedColumn>
      );
    }
    case "ready": {
      const { transcript } = state;
      return (
        <SharedColumn>
          <PageTitle
            title={transcript.conversation.title}
            facts={`Shared chat · ${askedOn(transcript)}`}
            actions={<OpenExplore />}
          />
          <ExploreTranscript
            messages={transcript.messages}
            showRawTrace
            conversationId={transcript.conversation.id}
            shareToken={props.shareToken}
          />
        </SharedColumn>
      );
    }
  }
}

/** The same column the open chat sits in. */
function SharedColumn(props: { children: ReactNode }) {
  return (
    <div className="neutral-lines mx-auto w-full max-w-[824px] space-y-8 px-4 pt-6 pb-14 sm:px-8 sm:pt-9">
      {props.children}
    </div>
  );
}

function OpenExplore() {
  return <Chip {...useSpaLink("/explore")}>Open Explore</Chip>;
}
