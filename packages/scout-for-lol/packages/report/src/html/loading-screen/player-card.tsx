import type {
  LoadingScreenParticipant,
  QueueType,
  Rank,
} from "@scout-for-lol/data";
import {
  getRuneInfo,
  getRuneTreeInfo,
  summoner,
  divisionToString,
} from "@scout-for-lol/data";
import { palette } from "@scout-for-lol/design-system/satori/colors";
import { font, fontForText } from "@scout-for-lol/design-system/satori/fonts";
import {
  getChampionLoadingImage,
  getSpellImage,
} from "#src/game-images/image-cache.ts";
import { getRuneIconUrl } from "#src/game-images/runes.ts";
import { first, keys, pickBy } from "remeda";

type PlayerCardVariant = "standard" | "compact";

type PlayerCardSizing = {
  width: number;
  height: number;
  iconSize: number;
  runeSize: number;
  championFontSize: number;
  playerFontSize: number;
  rankFontSize: number;
  overlayPadding: number;
  overlayTopPadding: number;
};

const PLAYER_CARD_SIZING: Record<PlayerCardVariant, PlayerCardSizing> = {
  standard: {
    width: 280,
    height: 480,
    iconSize: 34,
    runeSize: 38,
    championFontSize: 13,
    playerFontSize: 18,
    rankFontSize: 12,
    overlayPadding: 10,
    overlayTopPadding: 32,
  },
  compact: {
    width: 210,
    height: 360,
    iconSize: 26,
    runeSize: 30,
    championFontSize: 11,
    playerFontSize: 15,
    rankFontSize: 10,
    overlayPadding: 8,
    overlayTopPadding: 26,
  },
};

function capitalize(str: string): string {
  return str.charAt(0).toUpperCase() + str.slice(1);
}

function formatRankText(rank: Rank | undefined): string | undefined {
  if (rank === undefined) {
    return undefined;
  }
  return rank.tier === "master" ||
    rank.tier === "grandmaster" ||
    rank.tier === "challenger"
    ? capitalize(rank.tier)
    : `${capitalize(rank.tier)} ${divisionToString(rank.division)}`;
}

function formatMasteryPoints(points: number): string {
  return points >= 1_000_000
    ? `${(points / 1_000_000).toFixed(1)}M`
    : points >= 1000
      ? `${Math.round(points / 1000).toString()}K`
      : points.toString();
}

export function resolveParticipantRankDisplay(
  participant: LoadingScreenParticipant,
  queueType?: QueueType,
): { text: string; color: string } {
  if (participant.rankState.status === "hidden") {
    return { text: "Hidden", color: palette.grey[1] };
  }
  if (participant.rankState.status === "error") {
    return { text: "Error", color: palette.teams.red };
  }

  const ranks = participant.rankState.ranks;
  if (
    queueType === "solo" ||
    queueType === "flex" ||
    queueType === "ranked 5s"
  ) {
    const rank =
      queueType === "solo"
        ? ranks.solo
        : queueType === "flex"
          ? ranks.flex
          : ranks.ranked5s;
    return {
      text: formatRankText(rank) ?? "Unranked",
      color: rank === undefined ? palette.grey[1] : palette.gold[3],
    };
  }

  const soloRank = formatRankText(ranks.solo);
  if (soloRank !== undefined) {
    return { text: soloRank, color: palette.gold[3] };
  }
  const flexRank = formatRankText(ranks.flex);
  if (flexRank !== undefined) {
    return { text: `Flex ${flexRank}`, color: palette.gold[3] };
  }
  const ranked5sRank = formatRankText(ranks.ranked5s);
  return ranked5sRank === undefined
    ? { text: "Unranked", color: palette.grey[1] }
    : { text: `Ranked 5s ${ranked5sRank}`, color: palette.gold[3] };
}

/**
 * The spell icon, when there is a spell to show.
 *
 * A bot carries no summoner spells — the League client exposes its champion
 * and position and nothing else — so absence here is a fact about the
 * participant rather than a lookup that failed.
 */
function resolveSpellImage(spellId: number | undefined): string | undefined {
  if (spellId === undefined) {
    return undefined;
  }
  const name = first(
    keys(pickBy(summoner.data, (spell) => spell.key === spellId.toString())),
  );

  if (name === undefined) {
    return undefined;
  }

  const spellData = summoner.data[name];
  return spellData ? getSpellImage(spellData.image.full) : undefined;
}

function SummonerSpells({
  spell1Id,
  spell2Id,
  iconSize,
}: {
  spell1Id: number | undefined;
  spell2Id: number | undefined;
  iconSize: number;
}) {
  const spell1Img = resolveSpellImage(spell1Id);
  const spell2Img = resolveSpellImage(spell2Id);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "3px" }}>
      {spell1Img !== undefined && (
        <img
          src={spell1Img}
          alt=""
          style={{
            boxSizing: "border-box",
            width: `${iconSize.toString()}px`,
            height: `${iconSize.toString()}px`,
            borderRadius: "2px",
            border: `1px solid ${palette.gold[5]}`,
          }}
        />
      )}
      {spell2Img !== undefined && (
        <img
          src={spell2Img}
          alt=""
          style={{
            boxSizing: "border-box",
            width: `${iconSize.toString()}px`,
            height: `${iconSize.toString()}px`,
            borderRadius: "2px",
            border: `1px solid ${palette.gold[5]}`,
          }}
        />
      )}
    </div>
  );
}

function RuneIcons({
  keystoneRuneId,
  secondaryTreeId,
  runeSize,
}: {
  keystoneRuneId: number | undefined;
  secondaryTreeId: number | undefined;
  runeSize: number;
}) {
  const keystoneInfo =
    keystoneRuneId === undefined ? undefined : getRuneInfo(keystoneRuneId);
  const secondaryInfo =
    secondaryTreeId === undefined
      ? undefined
      : getRuneTreeInfo(secondaryTreeId);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "3px" }}>
      {keystoneInfo && (
        <img
          src={getRuneIconUrl(keystoneInfo.icon)}
          alt=""
          style={{
            boxSizing: "border-box",
            width: `${runeSize.toString()}px`,
            height: `${runeSize.toString()}px`,
            borderRadius: "50%",
            backgroundColor: "rgba(0, 0, 0, 0.5)",
            border: `1px solid ${palette.gold[5]}`,
          }}
        />
      )}
      {secondaryInfo && (
        <img
          src={getRuneIconUrl(secondaryInfo.icon)}
          alt=""
          style={{
            width: `${(runeSize - 8).toString()}px`,
            height: `${(runeSize - 8).toString()}px`,
            borderRadius: "50%",
            backgroundColor: "rgba(0, 0, 0, 0.4)",
          }}
        />
      )}
    </div>
  );
}

export function PlayerCard({
  participant,
  teamSide,
  variant = "standard",
  queueType,
}: {
  participant: LoadingScreenParticipant;
  teamSide: "blue" | "red" | "neutral";
  variant?: PlayerCardVariant | undefined;
  queueType?: QueueType | undefined;
}) {
  const sizing = PLAYER_CARD_SIZING[variant];
  const splashArt = getChampionLoadingImage(participant.championName);

  const borderColor = participant.isTrackedPlayer
    ? palette.gold.bright
    : teamSide === "blue"
      ? palette.teams.blue
      : teamSide === "red"
        ? palette.teams.red
        : palette.grey[2];

  const borderWidth = participant.isTrackedPlayer ? "3px" : "2px";

  const rankDisplay = resolveParticipantRankDisplay(participant, queueType);

  return (
    <div
      style={{
        boxSizing: "border-box",
        width: `${sizing.width.toString()}px`,
        height: `${sizing.height.toString()}px`,
        display: "flex",
        flexDirection: "column",
        position: "relative",
        overflow: "hidden",
        borderRadius: "4px",
        border: `${borderWidth} solid ${borderColor}`,
      }}
    >
      {/* Champion splash art background */}
      <img
        src={splashArt}
        alt=""
        style={{
          position: "absolute",
          top: 0,
          left: 0,
          width: "100%",
          height: "100%",
          objectFit: "cover",
        }}
      />

      {/* Tracked player glow effect */}
      {participant.isTrackedPlayer && (
        <div
          style={{
            position: "absolute",
            top: 0,
            left: 0,
            width: "100%",
            height: "100%",
            display: "flex",
            boxShadow: `inset 0 0 20px ${palette.gold.bright}40`,
          }}
        />
      )}

      {/* Bottom overlay with all player info */}
      <div
        style={{
          boxSizing: "border-box",
          position: "absolute",
          bottom: 0,
          left: 0,
          right: 0,
          display: "flex",
          flexDirection: "column",
          padding: `${sizing.overlayPadding.toString()}px`,
          paddingTop: `${sizing.overlayTopPadding.toString()}px`,
          background: "linear-gradient(transparent, rgba(0, 0, 0, 0.85) 30%)",
        }}
      >
        {/* Runes/spells row with name + rank in center */}
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "flex-end",
            width: "100%",
          }}
        >
          <RuneIcons
            keystoneRuneId={participant.keystoneRuneId}
            secondaryTreeId={participant.secondaryTreeId}
            runeSize={sizing.runeSize}
          />

          {/* Center: champion name, summoner name, rank */}
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              flex: 1,
              marginLeft: "6px",
              marginRight: "6px",
              overflow: "hidden",
            }}
          >
            {/* Champion name */}
            <span
              style={{
                fontSize: `${sizing.championFontSize.toString()}px`,
                fontFamily: font.body,
                fontWeight: 400,
                color: palette.grey[1],
                textShadow: "0 1px 3px rgba(0,0,0,0.9)",
                textTransform: "uppercase",
                letterSpacing: "1px",
              }}
            >
              {participant.championDisplayName}
            </span>

            {/* Summoner name */}
            <span
              style={{
                fontSize: `${sizing.playerFontSize.toString()}px`,
                fontFamily: fontForText("title", participant.summonerName),
                fontWeight: 700,
                color: participant.isTrackedPlayer
                  ? palette.gold.bright
                  : palette.gold[1],
                textShadow: "0 1px 3px rgba(0,0,0,0.9)",
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
                maxWidth: "100%",
              }}
            >
              {participant.summonerName}
            </span>

            {/* Rank tier text */}
            <span
              style={{
                fontSize: `${sizing.rankFontSize.toString()}px`,
                fontFamily: font.body,
                fontWeight: 700,
                color: rankDisplay.color,
                textShadow: "0 1px 2px rgba(0,0,0,0.9)",
                textTransform: "uppercase",
                letterSpacing: "1px",
              }}
            >
              {rankDisplay.text}
            </span>
            {participant.mastery !== undefined && (
              <span
                style={{
                  fontSize: `${Math.max(9, sizing.rankFontSize - 1).toString()}px`,
                  fontFamily: font.body,
                  fontWeight: 700,
                  color: palette.gold[2],
                  textShadow: "0 1px 2px rgba(0,0,0,0.9)",
                  letterSpacing: "0.5px",
                  whiteSpace: "nowrap",
                }}
              >
                M{participant.mastery.level.toString()} ·{" "}
                {formatMasteryPoints(participant.mastery.points)}
              </span>
            )}
          </div>

          <SummonerSpells
            spell1Id={participant.spell1Id}
            spell2Id={participant.spell2Id}
            iconSize={sizing.iconSize}
          />
        </div>
      </div>
    </div>
  );
}
