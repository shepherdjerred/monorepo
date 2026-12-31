import { z } from "zod";

/**
 * A server Riot resets ranks on, by its `Region`. Listed here, not imported,
 * because the season calendar sits below the Riot schemas. A region missing
 * from this list does not type-check where its reset is looked up.
 */
const ResetServerSchema = z.enum([
  "AMERICA_NORTH",
  "BRAZIL",
  "EU_EAST",
  "EU_WEST",
  "JAPAN",
  "KOREA",
  "LAT_NORTH",
  "LAT_SOUTH",
  "OCEANIA",
  "PBE",
  "RUSSIA",
  "SINGAPORE",
  "TAIWAN",
  "TURKEY",
  "VIETNAM",
]);
export type ResetServer = z.infer<typeof ResetServerSchema>;

/**
 * Hours from UTC on one server, as Riot's dates mean them. Riot writes every
 * reset in "local server time" and does not say which zone that is, so a server
 * covering two zones has both: the first to reach an hour, then the last.
 */
type ServerHours = readonly [first: number, last?: number];

/** Early January, when the yearly reset falls. */
export const JANUARY_HOURS: Record<ResetServer, ServerHours> = {
  AMERICA_NORTH: [-8],
  BRAZIL: [-3],
  EU_EAST: [2, 1],
  EU_WEST: [1, 0],
  JAPAN: [9],
  KOREA: [9],
  LAT_NORTH: [-5, -6],
  LAT_SOUTH: [-3],
  OCEANIA: [11, 10],
  PBE: [-8],
  RUSSIA: [3],
  SINGAPORE: [8, 7],
  TAIWAN: [8],
  TURKEY: [3],
  VIETNAM: [7],
};

/** Between two moments a rank may be from before the reset or after it. */
export type ServerResetWindow = { from: Date; until: Date };

/**
 * A rank reset, in Riot's local server time: when ranked closed, whose rank
 * changed, and when ranked opened again.
 */
export type RankReset = {
  whose: "everyone" | "master_and_above";
  /** `YYYY-MM-DDTHH:MM`, local server time. */
  closes: string;
  /** The same, for the opening. */
  opens: string;
  /** False while `opens` is Scout's guess and Riot has not given a time. */
  opensAnnounced: boolean;
  /** Each server Riot reset. A server that is not here was not. */
  servers: ReadonlyMap<ResetServer, ServerResetWindow>;
  /** From the first server's close to the last one's opening. */
  from: Date;
  until: Date;
};

function atOffset(local: string, hours: number): Date {
  return new Date(Date.parse(`${local}:00Z`) - hours * 3_600_000);
}

export function rankReset(
  reset: Pick<RankReset, "whose" | "closes" | "opens"> & {
    opensAnnounced?: boolean;
    hours: Partial<Record<ResetServer, ServerHours>>;
  },
): RankReset {
  const { whose, closes, opens, opensAnnounced = true, hours } = reset;
  const servers = new Map<ResetServer, ServerResetWindow>();
  for (const region of ResetServerSchema.options) {
    const server = hours[region];
    if (server === undefined) continue;
    const [first, last = first] = server;
    servers.set(region, {
      from: atOffset(closes, first),
      until: atOffset(opens, last),
    });
  }
  const windows = [...servers.values()];
  return {
    whose,
    closes,
    opens,
    opensAnnounced,
    servers,
    from: new Date(Math.min(...windows.map(({ from }) => from.getTime()))),
    until: new Date(Math.max(...windows.map(({ until }) => until.getTime()))),
  };
}
