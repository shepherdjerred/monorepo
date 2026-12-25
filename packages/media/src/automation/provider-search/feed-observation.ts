import type { MediaAutomationContext } from "#automation/context.ts";
import { readFeedSourceV1 } from "#automation/feeds/source.ts";
import type {
  CandidateSearchProgress,
  RankedCandidate,
  SearchRound,
} from "./progress.ts";

export async function includeFeedObservation<Candidate extends RankedCandidate>(
  progress: CandidateSearchProgress<Candidate>,
  input: Pick<
    SearchRound<Candidate>,
    "providers" | "cipher" | "assess" | "now"
  > & {
    db: MediaAutomationContext["db"];
    feedSourceId?: string | undefined;
  },
) {
  const { db, cipher, assess, providers, now, feedSourceId } = input;
  if (feedSourceId === undefined || !Number.isFinite(progress.deadline)) return;
  const source = await readFeedSourceV1(db, cipher, feedSourceId);
  if (providers.includes(source.providerId))
    await progress.recordFeed(source, cipher, assess, now());
}
