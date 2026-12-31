import { useCallback, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Shuffle } from "lucide-react";
import { Chip } from "@scout-for-lol/design-system/components/surfaces/chip";
import {
  EXPLORE_SUGGESTIONS,
  PERSISTENT_EXPLORE_SUGGESTION,
  type ExploreFeatureContext,
} from "@scout-for-lol/data";
import { pickDiverseSuggestions } from "#src/components/explore/transcript/explore-suggestions.ts";
import { useTRPC } from "#src/lib/query/trpc.ts";

/** Short on the page, sent as a question that stands on its own. */
type Starter = { readonly label: string; readonly prompt: string };

const STARTERS: readonly Starter[] = [
  { label: "Who dies the most?", prompt: "Who dies the most?" },
  {
    label: "Our best five",
    prompt: "Which five of us win the most when we play together?",
  },
  { label: "Who wins the most?", prompt: "Who wins the most?" },
];

/** The first questions on offer, and a way to see others. */
export function ExploreSuggestionChips(props: {
  readonly onSelect: (prompt: string) => void;
  readonly disabled?: boolean;
}) {
  const { onSelect, disabled = false } = props;
  const trpc = useTRPC();

  const daresQuery = useQuery(trpc.dares.status.queryOptions());
  const challengesQuery = useQuery(trpc.challenge.status.queryOptions());
  const guildsQuery = useQuery(trpc.guild.listManageable.queryOptions());

  const featureContext = useMemo<ExploreFeatureContext>(
    () => ({
      daresEnabled:
        daresQuery.data?.state === "available" &&
        daresQuery.data.guilds.some((g) => g.daresAvailable),
      challengesEnabled: challengesQuery.data?.enabled ?? false,
      competitionsEnabled: (guildsQuery.data?.length ?? 0) > 0,
      reportsEnabled: (guildsQuery.data?.length ?? 0) > 0,
      customsEnabled:
        guildsQuery.data?.some((g) => g.customsHistoryAvailable) ?? false,
      hallOfFameEnabled:
        guildsQuery.data?.some((g) => g.hallOfFameEnabled) ?? false,
    }),
    [daresQuery.data, challengesQuery.data, guildsQuery.data],
  );

  const [shuffled, setShuffled] = useState<{
    context: ExploreFeatureContext;
    prompts: string[];
  } | null>(null);
  // What a reader can ask about can change under a shuffled set, so a set
  // picked for other abilities is dropped.
  const prompts =
    shuffled?.context === featureContext ? shuffled.prompts : null;
  const starters =
    prompts?.map((prompt): Starter => ({ label: prompt, prompt })) ?? STARTERS;

  const handleShuffle = useCallback(() => {
    setShuffled((prev) => ({
      context: featureContext,
      prompts: pickDiverseSuggestions(EXPLORE_SUGGESTIONS, featureContext, {
        count: STARTERS.length,
        exclude: [
          PERSISTENT_EXPLORE_SUGGESTION,
          ...(prev?.prompts ?? STARTERS.map((starter) => starter.prompt)),
        ],
      }),
    }));
  }, [featureContext]);

  return (
    <div className="flex flex-wrap justify-center gap-2.5">
      {[
        ...starters,
        {
          label: PERSISTENT_EXPLORE_SUGGESTION,
          prompt: PERSISTENT_EXPLORE_SUGGESTION,
        },
      ].map((starter) => (
        <Chip
          key={starter.prompt}
          className="!h-auto min-h-10 bg-scout-canvas py-2 !leading-snug !whitespace-normal max-sm:min-h-11"
          disabled={disabled}
          onClick={() => {
            onSelect(starter.prompt);
          }}
        >
          {starter.label}
        </Chip>
      ))}
      <Chip
        variant="ghost"
        className="!w-10 justify-center !px-0 max-sm:!w-11"
        aria-label="Shuffle suggestions"
        title="Shuffle"
        onClick={handleShuffle}
      >
        <Shuffle className="size-4" aria-hidden="true" />
      </Chip>
    </div>
  );
}
