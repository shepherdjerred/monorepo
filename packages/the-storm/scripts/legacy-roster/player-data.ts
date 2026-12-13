import { gunzipSync } from "node:zlib";
import nbt from "prismarine-nbt";
import { z } from "zod";

/**
 * One archived `playerdata/<uuid>.dat`. 1.8-era Bukkit worlds record the
 * account id twice (file name and `UUIDMost`/`UUIDLeast`) and, when Bukkit
 * saved the file, the `bukkit` compound with the last known account name and
 * the first-join time. A file without that compound (a vanilla save) has no
 * name.
 */
export type PlayerFile = {
  uuid: string;
  name: string | undefined;
  firstPlayed: Date | undefined;
};

const PLAYER_FILE =
  /(?:^|\/)playerdata\/([\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12})\.dat$/u;

/** prismarine-nbt simplifies a long to its `[high, low]` signed 32-bit halves. */
const LongSchema = z.tuple([z.number().int(), z.number().int()]);

const PlayerSchema = z.looseObject({
  UUIDMost: LongSchema,
  UUIDLeast: LongSchema,
  bukkit: z
    .looseObject({
      // Checked when the roster is written, after reviewed corrections.
      lastKnownName: z.string().min(1).max(16),
      firstPlayed: LongSchema,
    })
    .optional(),
});

function unsigned(long: readonly [number, number]): bigint {
  const [high, low] = long;
  return (BigInt(high >>> 0) << 32n) | BigInt(low >>> 0);
}

function uuidOf(
  most: readonly [number, number],
  least: readonly [number, number],
): string {
  const hex = ((unsigned(most) << 64n) | unsigned(least))
    .toString(16)
    .padStart(32, "0");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** The account id a member path names, or undefined when it is not a player file. */
export function playerFileId(memberName: string): string | undefined {
  return PLAYER_FILE.exec(memberName)?.[1];
}

/** Reads one gzipped player file; the stored id must match the file name. */
export function parsePlayerFile(
  memberName: string,
  gzipped: Uint8Array,
): PlayerFile {
  const fileId = playerFileId(memberName);
  if (fileId === undefined) {
    throw new Error(`${memberName} is not a playerdata/<uuid>.dat member`);
  }
  const root = nbt.parseUncompressed(Buffer.from(gunzipSync(gzipped)), "big");
  const simplified: unknown = nbt.simplify(root);
  const parsed = PlayerSchema.safeParse(simplified);
  if (!parsed.success) {
    throw new Error(`${memberName}: ${z.prettifyError(parsed.error)}`);
  }
  const player = parsed.data;
  const stored = uuidOf(player.UUIDMost, player.UUIDLeast);
  if (stored !== fileId) {
    throw new Error(
      `${memberName} stores account ${stored}, not its file name`,
    );
  }
  return {
    uuid: fileId,
    name: player.bukkit?.lastKnownName,
    firstPlayed:
      player.bukkit === undefined
        ? undefined
        : new Date(
            Number(BigInt.asIntN(64, unsigned(player.bukkit.firstPlayed))),
          ),
  };
}
