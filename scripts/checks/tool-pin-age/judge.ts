/**
 * The 30-day rule for tool pins, judged from recorded dates alone.
 *
 * `config/tool-pin-ages.json` holds one record per tool in `.mise.toml`: the
 * version, when upstream published it, and when this repository adopted it (or
 * accepted it again once a young release had turned 30 days old). Age is
 * measured between those two dates, not against today, so a verdict needs no
 * network and a pass never expires.
 */

import { z } from "zod";

export const PINS_FILE = ".mise.toml";
export const RECORDS_FILE = "config/tool-pin-ages.json";
export const UPDATE_COMMAND = "bun run check-tool-pin-age --update";

const MINIMUM_AGE_DAYS = 30;
const DAY_MS = 86_400_000;
const MINIMUM_REASON_LENGTH = 40;

const TimestampSchema = z.iso.datetime();

/** An advisory a reader can look up, so an exception names what it fixes. */
const AdvisorySchema = z
  .string()
  .regex(
    /^(?:CVE-\d{4}-\d{4,}|GHSA(?:-[2-9cfghjmpqrvwx]{4}){3}|RUSTSEC-\d{4}-\d{4}|GO-\d{4}-\d{4,})$/u,
    "name the advisory by its CVE, GHSA, RUSTSEC or GO identifier",
  );

const ExceptionSchema = z.discriminatedUnion("kind", [
  // Young when this check was added. The set can only shrink.
  z.strictObject({
    kind: z.literal("starting-list"),
    oldEnoughOn: z.iso.date(),
  }),
  z.strictObject({
    kind: z.literal("critical-security-fix"),
    advisory: AdvisorySchema,
    reason: z.string().trim().min(MINIMUM_REASON_LENGTH),
  }),
]);

const PinRecordSchema = z.strictObject({
  version: z.string().min(1),
  released: TimestampSchema,
  adopted: TimestampSchema,
  /** Where `released` comes from: a release page or the lookup command. */
  source: z.string().min(1),
  exception: ExceptionSchema.optional(),
});
export type PinRecord = z.infer<typeof PinRecordSchema>;

const RecordsFileSchema = z.strictObject({
  tools: z.record(z.string(), PinRecordSchema),
});

const PinsSchema = z.object({
  tools: z.record(
    z.string(),
    z.union([
      z.string(),
      z
        .looseObject({ version: z.string() })
        .transform(({ version }) => version),
    ]),
  ),
});

export type Pins = Readonly<Record<string, string>>;
export type Records = Readonly<Record<string, PinRecord>>;

/** Each tool in a parsed `.mise.toml` with its requested version. */
export function parsePins(miseToml: unknown): Pins {
  return PinsSchema.parse(miseToml).tools;
}

export function parseRecords(text: string): Records {
  return RecordsFileSchema.parse(JSON.parse(text)).tools;
}

/** When a release has been public for 30 full days. */
export function oldEnoughAt(released: string): Date {
  return new Date(Date.parse(released) + MINIMUM_AGE_DAYS * DAY_MS);
}

export function isoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export function adoptedYoung(record: PinRecord): boolean {
  return new Date(record.adopted) < oldEnoughAt(record.released);
}

function recordProblems(record: PinRecord, now: Date): string[] {
  const { adopted, exception, released } = record;
  const oldEnoughOn = isoDate(oldEnoughAt(released));
  // Both dates being in the past is the one use of the clock. It can turn a
  // failure into a pass as time moves on, never the reverse.
  if (new Date(adopted) > now) return ["its adoption date is in the future"];
  if (!adoptedYoung(record)) {
    return exception === undefined
      ? []
      : [
          `it was old enough when adopted; remove its exception (\`${UPDATE_COMMAND}\`)`,
        ];
  }
  if (exception === undefined) {
    return [
      `released ${released} and adopted ${adopted}, under ${String(MINIMUM_AGE_DAYS)} days later. Wait until ${oldEnoughAt(released).toISOString()}, then run \`${UPDATE_COMMAND}\`. Only a critical security fix qualifies early, with an exception that names the advisory`,
    ];
  }
  return exception.kind === "starting-list" &&
    exception.oldEnoughOn !== oldEnoughOn
    ? [`its oldEnoughOn must be ${oldEnoughOn}, 30 days after its release`]
    : [];
}

/** Pins with no usable record, too young, or with a record nothing pins. */
export function ageViolations(
  pins: Pins,
  records: Records,
  now: Date,
): string[] {
  const violations = Object.entries(pins).flatMap(([tool, version]) => {
    const record = records[tool];
    const problems =
      record?.version === version
        ? recordProblems(record, now)
        : [
            `release date unknown, which never counts as old enough; record it with \`${UPDATE_COMMAND}\``,
          ];
    return problems.map((problem) => `${tool}@${version}: ${problem}`);
  });
  const stale = Object.keys(records)
    .filter((tool) => !(tool in pins))
    .map(
      (tool) =>
        `${tool}: recorded but no longer pinned; remove it (\`${UPDATE_COMMAND}\`)`,
    );
  return [...violations, ...stale];
}

function startingList(records: Records): Set<string> {
  return new Set(
    Object.entries(records)
      .filter(([, { exception }]) => exception?.kind === "starting-list")
      .map(([tool, { version }]) => `${tool}@${version}`),
  );
}

/**
 * Starting-list entries the change base did not have. `base` is undefined only
 * for the change that adds the records file, whose list is the starting one.
 */
export function startingListGrowth(
  records: Records,
  base: Records | undefined,
): string[] {
  if (base === undefined) return [];
  const atBase = startingList(base);
  return [...startingList(records)]
    .filter((pin) => !atBase.has(pin))
    .map(
      (pin) =>
        `${pin}: new on the starting list, which can only shrink; wait until the release is old enough`,
    );
}
