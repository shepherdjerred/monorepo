import {
  RIOT_PUUID_LENGTH,
  RawInfoSchema,
  RawMatchSchema,
  RawMetadataSchema,
  storedIdentityIssue,
  type RawMatch,
  type RiotMatchId,
} from "@scout-for-lol/data";
import {
  preserveRawJson,
  withoutUnknownFields,
} from "@scout-for-lol/data/league/preserve-raw-json.ts";
import { z } from "zod";
import { puuidHash } from "#src/league/crawl/crawl-config.ts";
import { PersonalRiotError } from "./personal-riot-error.ts";

/** Only the fields this build knows, at every depth. */
const KnownMatchSchema = z.strictObject({
  metadata: RawMetadataSchema,
  info: RawInfoSchema,
});

type RawParticipant = RawMatch["info"]["participants"][number];

/**
 * A game as the personal store keeps it: Riot's Match-V5 document, where a
 * player who asked to be erased is an `unresolved` row with no identity. Their
 * champion and result stay, because the owner's game makes no sense without
 * them.
 */
const PersonalMatchDocumentSchema = preserveRawJson(
  KnownMatchSchema.superRefine((match, ctx) => {
    const named = new Set<string>();
    for (const [index, participant] of match.info.participants.entries()) {
      const issue = personalIdentityIssue(participant);
      if (issue !== null) {
        ctx.addIssue({
          code: "custom",
          path: ["info", "participants", index],
          message: issue,
        });
      }
      if (participant.puuid !== null) named.add(participant.puuid);
    }
    if (match.metadata.participants.some((puuid) => !named.has(puuid))) {
      ctx.addIssue({
        code: "custom",
        path: ["metadata", "participants"],
        message: "The metadata names a player no row does",
      });
    }
  }),
);

function personalIdentityIssue(participant: RawParticipant): string | null {
  if (participant.participantKind !== "unresolved") {
    return storedIdentityIssue(participant, false);
  }
  const named =
    participant.puuid !== null ||
    participant.leagueClientUuid !== undefined ||
    participant.summonerId !== undefined ||
    participant.summonerName !== undefined ||
    participant.riotIdName !== undefined ||
    participant.riotIdGameName !== undefined ||
    participant.riotIdTagline !== "";
  return named ? "An erased player's row still names them" : null;
}

/** Riot's answer for `matchId`; any other shape or game is a `riot_invalid`. */
export function parsePersonalRiotMatch(
  raw: unknown,
  matchId: RiotMatchId,
): RawMatch {
  const parsed = RawMatchSchema.safeParse(raw);
  if (!parsed.success || parsed.data.metadata.matchId !== matchId) {
    throw new PersonalRiotError("riot_invalid");
  }
  return parsed.data;
}

/** The hashes of everyone a game names; bots and erased players name nobody. */
export function participantHashesOf(match: RawMatch): string[] {
  return [
    ...new Set(
      match.info.participants.flatMap((participant) =>
        participant.puuid?.length === RIOT_PUUID_LENGTH
          ? [puuidHash(participant.puuid)]
          : [],
      ),
    ),
  ];
}

/**
 * The game without the players in `erasedHashes`. Works on Riot's own document
 * and on one already cleaned, so a later erasure can clean a stored file.
 *
 * With someone erased, the whole document keeps only fields this build knows:
 * a field Riot adds later could hold their name, in their own row or in
 * anyone else's. The lobby's name goes too, because it can be a player's.
 */
export function cleanPersonalMatch(
  match: RawMatch,
  erasedHashes: ReadonlySet<string>,
): RawMatch {
  const erased = new Set(
    match.info.participants.flatMap(({ puuid }) =>
      puuid !== null && erasedHashes.has(puuidHash(puuid)) ? [puuid] : [],
    ),
  );
  if (erased.size === 0) return match;
  const known = withoutUnknownFields(KnownMatchSchema, match);
  const { gameName: _lobby, ...info } = known.info;
  const cleaned: RawMatch = {
    metadata: {
      ...known.metadata,
      participants: known.metadata.participants.filter(
        (puuid) => !erased.has(puuid),
      ),
    },
    info: {
      ...info,
      participants: info.participants.map((participant) =>
        participant.puuid !== null && erased.has(participant.puuid)
          ? withoutIdentity(participant)
          : participant,
      ),
    },
  };
  // An ID left anywhere else must stop the save, never be stored quietly.
  const text = JSON.stringify(cleaned);
  const ids = match.info.participants.flatMap(({ puuid, summonerId }) =>
    puuid !== null && erased.has(puuid) ? [puuid, summonerId ?? ""] : [],
  );
  if (ids.some((id) => id !== "" && text.includes(id))) {
    throw new Error("A cleaned personal game still names an erased player");
  }
  return cleaned;
}

function withoutIdentity(participant: RawParticipant): RawParticipant {
  const {
    summonerId: _summonerId,
    summonerName: _summonerName,
    riotIdName: _riotIdName,
    riotIdGameName: _riotIdGameName,
    leagueClientUuid: _leagueClientUuid,
    ...rest
  } = participant;
  return {
    ...rest,
    puuid: null,
    participantKind: "unresolved",
    riotIdTagline: "",
  };
}

/** One minified document, zstd-compressed. */
export function encodePersonalMatch(match: RawMatch): Uint8Array {
  const document = PersonalMatchDocumentSchema.parse(match);
  return Bun.zstdCompressSync(
    new TextEncoder().encode(JSON.stringify(document)),
  );
}

export function decodePersonalMatch(bytes: Uint8Array): RawMatch {
  const text = new TextDecoder().decode(Bun.zstdDecompressSync(bytes));
  return PersonalMatchDocumentSchema.parse(JSON.parse(text));
}
