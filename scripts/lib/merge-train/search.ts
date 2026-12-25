/**
 * Which members make a Merge Train fail a gate.
 *
 * Members are merged in order, so a passing start and a failing end always
 * hold one member whose merge turns the gate from pass to fail. Each round
 * probes a few points between them at once, so it takes few rounds to find.
 * That member is then left out and the rest are judged again.
 */

export type GateResult = { readonly passed: boolean; readonly output: string };

export type SearchInput<Member> = {
  readonly members: readonly Member[];
  /** Merges `member` onto `staged`; undefined when they conflict. */
  readonly merge: (
    staged: string,
    member: Member,
  ) => Promise<string | undefined>;
  /** Runs one gate on `commit`, which holds main and `members`. */
  readonly probe: (
    gate: string,
    commit: string,
    members: readonly Member[],
  ) => Promise<GateResult>;
  readonly main: string;
  /** The gates that failed on all of `members`, with what each printed. */
  readonly failures: ReadonlyMap<string, string>;
  /** How many probes may run at once. */
  readonly width: number;
  /** False once no more probes may start; what was found so far stands. */
  readonly mayContinue: () => boolean;
};

export type Culprit<Member> = {
  readonly member: Member;
  readonly gate: string;
  readonly output: string;
};

export type SearchResult<Member> = {
  readonly culprits: readonly Culprit<Member>[];
  /** Gates that main fails without any member, so no member is blamed. */
  readonly failingOnMain: readonly string[];
  /** True when every gate passes once the culprits are gone, except main's own. */
  readonly settled: boolean;
};

/** Main, then main plus one more member at each index. */
async function stageAll<Member>(
  input: SearchInput<Member>,
  members: readonly Member[],
): Promise<string[] | undefined> {
  const commits = [input.main];
  let staged = input.main;
  for (const member of members) {
    const next = await input.merge(staged, member);
    if (next === undefined) return undefined;
    commits.push(next);
    staged = next;
  }
  return commits;
}

/** Up to `width` member counts spread over `from`..`to`, always with `from`. */
function pointsBetween(from: number, to: number, width: number): number[] {
  const step = Math.max(1, (to - from + 1) / width);
  const points: number[] = [];
  for (let at = from; at <= to && points.length < width; at += step) {
    points.push(Math.floor(at));
  }
  return points;
}

type Failure = {
  readonly commits: readonly string[];
  readonly output: string;
  /** Members already known to pass together; -1 when main is not known to. */
  readonly passing: number;
};

/**
 * The index of the first member whose merge breaks `gate`, given that all of
 * `members` fail it; "main" when main fails alone.
 */
async function firstCulprit<Member>(
  input: SearchInput<Member>,
  gate: string,
  members: readonly Member[],
  failure: Failure,
): Promise<{ index: number; output: string } | "main" | "stopped"> {
  let { passing, output } = failure;
  let failing = members.length;
  while (failing - passing > 1) {
    if (!input.mayContinue()) return "stopped";
    const points = pointsBetween(passing + 1, failing - 1, input.width);
    const results = await Promise.all(
      points.map(async (point) => ({
        point,
        ...(await input.probe(
          gate,
          failure.commits[point] ?? input.main,
          members.slice(0, point),
        )),
      })),
    );
    const broken = results.find((result) => !result.passed);
    if (broken !== undefined) {
      if (broken.point === 0) return "main";
      failing = broken.point;
      output = broken.output;
    }
    passing =
      results.findLast(({ point, passed }) => passed && point < failing)
        ?.point ?? passing;
  }
  return { index: failing - 1, output };
}

type GateSearch<Member> = {
  readonly culprits: readonly Culprit<Member>[];
  readonly end: "passes" | "main" | "stopped";
};

/** Leaves members out until `gate` passes on the rest. */
async function searchGate<Member>(
  input: SearchInput<Member>,
  gate: string,
  aboard: readonly Member[],
  firstOutput: string | undefined,
): Promise<GateSearch<Member>> {
  const culprits: Culprit<Member>[] = [];
  let members = aboard;
  let output = firstOutput;
  let passing = -1;
  for (;;) {
    const commits = await stageAll(input, members);
    // Leaving a culprit out can make a later member conflict. Assembly handles
    // that; what is already named still stands.
    if (commits === undefined || !input.mayContinue())
      return { culprits, end: "stopped" };
    if (output === undefined) {
      const end = commits.at(-1) ?? input.main;
      const whole = await input.probe(gate, end, members);
      if (whole.passed) return { culprits, end: "passes" };
      output = whole.output;
    }
    const found = await firstCulprit(input, gate, members, {
      commits,
      output,
      passing,
    });
    if (found === "main" || found === "stopped")
      return { culprits, end: found };
    const { index } = found;
    culprits.push(
      ...members
        .slice(index, index + 1)
        .map((member) => ({ member, gate, output: found.output })),
    );
    members = members.filter((_member, position) => position !== index);
    // Everyone before the culprit passed, so with nobody after it this is done.
    if (members.length === index) return { culprits, end: "passes" };
    passing = index;
    output = undefined;
  }
}

export async function findCulprits<Member>(
  input: SearchInput<Member>,
): Promise<SearchResult<Member>> {
  const culprits: Culprit<Member>[] = [];
  const failingOnMain: string[] = [];
  for (const [gate, output] of input.failures) {
    const out = new Set(culprits.map(({ member }) => member));
    const members = input.members.filter((member) => !out.has(member));
    if (members.length === 0) break;
    // The first failure was seen with everyone aboard, so it only counts then.
    const known = out.size === 0 ? output : undefined;
    const found = await searchGate(input, gate, members, known);
    culprits.push(...found.culprits);
    if (found.end === "stopped")
      return { culprits, failingOnMain, settled: false };
    if (found.end === "main") failingOnMain.push(gate);
  }
  return { culprits, failingOnMain, settled: true };
}
