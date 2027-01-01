import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChartColumn, Flag, MessageSquare, Trophy } from "lucide-react";
import type { ExploreConversation } from "@scout-for-lol/data";
import { ArtStage, ContourMap } from "@scout-for-lol/design-system/art";
import { Chip } from "@scout-for-lol/design-system/components/surfaces/chip";
import { Panel } from "@scout-for-lol/design-system/components/surfaces/panel";
import { RowIcon } from "@scout-for-lol/design-system/domain/rows/row-icon";
import { RowList } from "@scout-for-lol/design-system/domain/rows/row-list";
import { SentenceRow } from "@scout-for-lol/design-system/domain/rows/sentence-row";
import { ExploreSuggestionChips } from "#src/components/explore/transcript/explore-suggestion-chips.tsx";
import { useExploreAbilities } from "#src/hooks/use-explore-abilities.ts";
import { useSpaLink } from "#src/hooks/use-spa-link.ts";
import {
  EXPLORE_CHAT_LIST_LIMIT,
  chatDay,
} from "#src/lib/explore/explore-chat-groups.ts";
import { useTRPC } from "#src/lib/query/trpc.ts";

const RECENT_CHATS = 3;

/** Explore before a question: ask, pick a chat back up, or make something. */
export function ExploreLanding(props: {
  readonly composer: ReactNode;
  readonly error: ReactNode;
  readonly disabled: boolean;
  readonly onAsk: (question: string) => void;
  readonly onSeeAll: () => void;
}) {
  return (
    <div className="mx-auto w-full max-w-[1128px] space-y-7 px-4 py-6 sm:px-8 sm:py-8">
      <ArtStage
        align="centre"
        aria-labelledby="explore-title"
        art={<ContourMap layout="centre" />}
      >
        <h1
          id="explore-title"
          className="font-display text-4xl leading-tight font-bold text-balance sm:text-6xl"
        >
          What do you want to know?
        </h1>
        <div className="mt-6 w-[45rem] max-w-full">{props.composer}</div>
        {props.error !== null && (
          <div className="mt-4 w-[45rem] max-w-full">{props.error}</div>
        )}
        <div className="mt-4">
          <ExploreSuggestionChips
            onSelect={props.onAsk}
            disabled={props.disabled}
          />
        </div>
      </ArtStage>

      <div className="grid items-start gap-7 lg:grid-cols-2">
        <RecentChats onSeeAll={props.onSeeAll} />
        <MakeSomething onAsk={props.onAsk} disabled={props.disabled} />
      </div>
    </div>
  );
}

const PANEL_TITLE = "font-display text-2xl font-bold";

function RecentChats(props: { readonly onSeeAll: () => void }) {
  const trpc = useTRPC();
  const { data: chats = [] } = useQuery({
    ...trpc.explore.list.queryOptions(),
    staleTime: 60_000,
  });
  if (chats.length === 0) return null;
  return (
    <Panel asChild>
      <section aria-labelledby="explore-chats">
        <div className="mb-4 flex min-h-10 flex-wrap items-center justify-between gap-2">
          <h2 id="explore-chats" className={PANEL_TITLE}>
            Your chats
          </h2>
          <Chip variant="ghost" onClick={props.onSeeAll}>
            {chats.length >= EXPLORE_CHAT_LIST_LIMIT
              ? `See latest ${String(EXPLORE_CHAT_LIST_LIMIT)}`
              : `See all ${String(chats.length)}`}
          </Chip>
        </div>
        <RowList className="-mx-3.5" aria-labelledby="explore-chats">
          {chats.slice(0, RECENT_CHATS).map((chat) => (
            <ChatRow key={chat.id} chat={chat} />
          ))}
        </RowList>
      </section>
    </Panel>
  );
}

function ChatRow(props: { readonly chat: ExploreConversation }) {
  const { chat } = props;
  return (
    <SentenceRow
      {...useSpaLink(`/explore/${chat.id}`)}
      leading={
        <RowIcon>
          <MessageSquare size={20} />
        </RowIcon>
      }
      sentence={<b>{chat.title}</b>}
      detail={chatDay(chat.updatedAt)}
    />
  );
}

type Making = {
  title: string;
  detail: string;
  prompt: string;
  icon: ReactNode;
};

const COMPETITION: Making = {
  title: "Start a competition",
  detail: "Highest win rate, at least 5 games",
  prompt: "Start a competition tracking highest win rate with at least 5 games",
  icon: <Trophy size={20} />,
};
const REPORT: Making = {
  title: "Get a weekly report",
  detail: "Who climbed the most",
  prompt: "Create a weekly report of who climbed the most",
  icon: <ChartColumn size={20} />,
};
const DARE: Making = {
  title: "Dare a friend",
  detail: "Get a pentakill",
  prompt: "Create a dare that someone gets a pentakill",
  icon: <Flag size={20} />,
};

function MakeSomething(props: {
  readonly onAsk: (question: string) => void;
  readonly disabled: boolean;
}) {
  const abilities = useExploreAbilities(true);
  const makings = [
    ...(abilities.competitions ? [COMPETITION] : []),
    ...(abilities.reportGuildIds.size > 0 ? [REPORT] : []),
    ...(abilities.dares ? [DARE] : []),
  ];
  if (makings.length === 0) return null;
  return (
    <Panel asChild>
      <section aria-labelledby="explore-make">
        <div className="mb-4 flex min-h-10 items-center">
          <h2 id="explore-make" className={PANEL_TITLE}>
            Make something
          </h2>
        </div>
        <RowList className="-mx-3.5" aria-labelledby="explore-make">
          {makings.map((making) => (
            <SentenceRow
              key={making.title}
              leading={<RowIcon>{making.icon}</RowIcon>}
              sentence={<b>{making.title}</b>}
              detail={making.detail}
              disabled={props.disabled}
              onPress={() => {
                props.onAsk(making.prompt);
              }}
            />
          ))}
        </RowList>
      </section>
    </Panel>
  );
}
