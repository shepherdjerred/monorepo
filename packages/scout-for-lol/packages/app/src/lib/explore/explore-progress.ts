import { z } from "zod";
import type { ExploreTraceEntry } from "@scout-for-lol/data";

/**
 * What a turn in flight has done and is doing, in a reader's words.
 *
 * Built from the run's own tool events, so a line appears only for work that
 * happened. Tool names never reach the page, and nothing here states a count.
 */
export type ProgressLine = { text: string; state: "done" | "now" };

type StepWords = { now: string; done: string };

const READING: StepWords = { now: "Reading games", done: "Read the games" };
const FETCHING: StepWords = {
  now: "Fetching games",
  done: "Fetched the games",
};
const CHECKING_QUERY: StepWords = {
  now: "Checking the question",
  done: "Checked the question",
};
const WORKING_OUT: StepWords = {
  now: "Working out the numbers",
  done: "Worked out the numbers",
};
const REVIEWING: StepWords = {
  now: "Going through the game",
  done: "Went through the game",
};
const RANKS: StepWords = { now: "Checking ranks", done: "Checked ranks" };

const STEP_WORDS = new Map<string, StepWords>([
  ["run_report_query", READING],
  ["materialize_query_dataset", READING],
  ["materialize_raw_documents", READING],
  ["inspect_player_coverage", READING],
  ["acquire_match_history", FETCHING],
  ["acquire_match_timelines", FETCHING],
  ["acquire_ranked_history", RANKS],
  ["get_ranked_snapshot", RANKS],
  ["validate_report_query", CHECKING_QUERY],
  ["format_report_query", CHECKING_QUERY],
  ["inspect_dataset_schema", CHECKING_QUERY],
  ["analyze_javascript", WORKING_OUT],
  ["select_dataset_values", WORKING_OUT],
  ["review_match", REVIEWING],
  ["summarize_match_timeline", REVIEWING],
]);

const TOPICS: readonly [RegExp, string][] = [
  [/dare/u, "dares"],
  [/challenge/u, "challenges"],
  [/clash/u, "Clash"],
  [/competition/u, "competitions"],
  [/hall_of_fame/u, "the Hall of Fame"],
  [/champion/u, "champions"],
  [/patch/u, "patch notes"],
  [/^lookup_(?:item|rune|ability|summoner_spell)$/u, "the game's data"],
  [/report|subscription|guild|server|creation/u, "your server"],
];

const OTHER: StepWords = { now: "Working on it", done: "" };

const PlayerInputSchema = z.looseObject({ query: z.string().trim().min(1) });
const PlayerResultSchema = z.looseObject({ candidates: z.array(z.unknown()) });

function playerWords(entry: ExploreTraceEntry): StepWords {
  const input =
    entry.rawInput?.kind === "value"
      ? PlayerInputSchema.safeParse(entry.rawInput.value)
      : null;
  const name = input?.success === true ? input.data.query : "the player";
  const result =
    entry.rawOutput?.kind === "value"
      ? PlayerResultSchema.safeParse(entry.rawOutput.value)
      : null;
  const nobody =
    result?.success === true && result.data.candidates.length === 0;
  return {
    now: `Looking up ${name}`,
    done: nobody ? `Couldn't find ${name}` : `Found ${name}`,
  };
}

function stepWords(entry: ExploreTraceEntry): StepWords {
  if (entry.toolName === "resolve_player") return playerWords(entry);
  const words = STEP_WORDS.get(entry.toolName);
  if (words !== undefined) return words;
  const topic = TOPICS.find(([pattern]) => pattern.test(entry.toolName))?.[1];
  return topic === undefined
    ? OTHER
    : { now: `Checking ${topic}`, done: `Checked ${topic}` };
}

/** Between tools the run is either writing or deciding what to do next. */
function idleLine(activity: string): string {
  return activity.startsWith("Writing") ? "Writing the answer" : "Thinking";
}

/**
 * Finished steps in order with repeats merged, then what is happening now.
 * A step that failed is left out: the run tries another way, and the attempt
 * stays in the full list of steps.
 */
export function progressLines(
  trace: readonly ExploreTraceEntry[],
  activity: string | null,
): ProgressLine[] {
  const done: string[] = [];
  let now: string | null = null;
  for (const entry of trace) {
    const words = stepWords(entry);
    if (entry.status === "running") now = words.now;
    else if (
      entry.status === "succeeded" &&
      words.done !== "" &&
      !done.includes(words.done)
    )
      done.push(words.done);
  }
  const current = now ?? (activity === null ? null : idleLine(activity));
  return [
    ...done.map((text): ProgressLine => ({ text, state: "done" })),
    ...(current === null
      ? []
      : [{ text: current, state: "now" } satisfies ProgressLine]),
  ];
}
