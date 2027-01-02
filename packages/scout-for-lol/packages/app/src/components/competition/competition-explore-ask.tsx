import { AskBar } from "@scout-for-lol/design-system/domain/ask/ask-bar";
import { useQuery } from "@tanstack/react-query";
import { useId } from "react";
import { useNavigate } from "react-router";
import { SECTION_HEADING } from "#src/components/friendly-classes.ts";
import { openExploreWithDraft } from "#src/lib/explore/explore-draft-link.ts";
import { useTRPC } from "#src/lib/query/trpc.ts";

/** Explore keeps 2,000 characters in all, so the prefix takes its share. */
const PREFIX = "Start a competition: ";
const MAX_LENGTH = 2000 - PREFIX.length;

/**
 * The way to every competition the form doesn't offer. Explore gets the words
 * as a draft, so nothing is sent or spent until the person presses send there.
 */
export function CompetitionExploreAsk() {
  const trpc = useTRPC();
  const navigate = useNavigate();
  const headingId = useId();
  const status = useQuery(trpc.explore.status.queryOptions());
  if (status.data?.enabled !== true) return null;
  return (
    <section aria-labelledby={headingId} className="grid gap-4">
      <h2 id={headingId} className={SECTION_HEADING}>
        Something else in mind?
      </h2>
      <AskBar
        label="Describe a competition"
        placeholder="Most Ahri wins, ranked only, at least 10 games"
        maxLength={MAX_LENGTH}
        onSubmit={(question) => {
          void openExploreWithDraft(navigate, `${PREFIX}${question}`);
        }}
      />
    </section>
  );
}
