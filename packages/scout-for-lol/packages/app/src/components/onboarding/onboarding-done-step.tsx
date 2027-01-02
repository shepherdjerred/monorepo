import { useId } from "react";
import { BarChart3, Trophy } from "lucide-react";
import type { DiscordChannelId, DiscordGuildId } from "@scout-for-lol/data";
import {
  ArtFigure,
  PeopleRings,
  type ArtPerson,
} from "@scout-for-lol/design-system/art";
import { chipVariants } from "@scout-for-lol/design-system/components/surfaces/chip";
import { HeroPanel } from "@scout-for-lol/design-system/domain/profile/hero-panel";
import { RowIcon } from "@scout-for-lol/design-system/domain/rows/row-icon";
import { RowList } from "@scout-for-lol/design-system/domain/rows/row-list";
import { SentenceRow } from "@scout-for-lol/design-system/domain/rows/sentence-row";
import {
  COMPETITION_EXAMPLES,
  REPORT_EXAMPLES,
} from "#src/lib/onboarding/onboarding-examples.ts";
import type { ExtraChoice } from "#src/lib/onboarding/onboarding-steps.ts";
import {
  HERO_TITLE,
  SECTION_HEADING,
} from "#src/components/friendly-classes.ts";
import { OnboardingShell } from "#src/components/onboarding/onboarding-shell.tsx";

export type DonePlayer = {
  channelId: DiscordChannelId;
  player: { id: number; discordId: string | null };
};

/** Where the next game posts, said with the channels' real names. */
export function postingSentence(
  players: readonly DonePlayer[],
  channels: readonly { id: DiscordChannelId; name: string }[],
): string {
  const posting = new Set(players.map((entry) => entry.channelId));
  const names = channels
    .filter((channel) => posting.has(channel.id))
    .map((channel) => `#${channel.name}`);
  const [first, second] = names;
  if (first === undefined) return "The next game posts in Discord.";
  if (second === undefined) return `The next game posts in ${first}.`;
  return names.length === 2
    ? `The next games post in ${first} and ${second}.`
    : `The next games post in ${names.length.toString()} channels.`;
}

/** One ring for each tracked player, yours highlighted. */
function rings(
  players: readonly DonePlayer[],
  discordId: string,
): readonly ArtPerson[] {
  const byId = new Map<number, ArtPerson>();
  for (const { player } of players) {
    byId.set(player.id, {
      id: player.id.toString(),
      value: 1,
      you: player.discordId === discordId,
    });
  }
  return [...byId.values()];
}

export function OnboardingDoneStep(props: {
  guildId: DiscordGuildId;
  discordId: string;
  players: readonly DonePlayer[];
  channels: readonly { id: DiscordChannelId; name: string }[];
  onAddPlayers: () => void;
  onPick: (extra: ExtraChoice, exampleId: string) => void;
  onFinish: () => void;
  onBack: () => void;
}) {
  const headingId = useId();
  const tracking = props.players.length > 0;
  const firstChannel = props.players[0]?.channelId;
  return (
    <OnboardingShell wide>
      <HeroPanel
        aria-labelledby={headingId}
        artSlot={
          <ArtFigure>
            <PeopleRings
              people={rings(props.players, props.discordId)}
              outOf={1}
              places={5}
            />
          </ArtFigure>
        }
      >
        <div className="grid justify-items-start gap-3 py-6">
          <h1 id={headingId} className={HERO_TITLE}>
            {tracking ? "You’re all set" : "No players yet"}
          </h1>
          {tracking ? (
            <p className="m-0 font-display text-3xl leading-tight text-balance [overflow-wrap:anywhere]">
              {postingSentence(props.players, props.channels)}
            </p>
          ) : null}
          <div className="mt-2 flex flex-wrap gap-2">
            {tracking ? null : (
              <button
                type="button"
                className={chipVariants({ variant: "go" })}
                onClick={props.onAddPlayers}
              >
                Add players
              </button>
            )}
            <button
              type="button"
              className={chipVariants({
                variant: tracking ? "go" : "default",
              })}
              onClick={props.onFinish}
            >
              Go to your server
            </button>
            {firstChannel === undefined ? null : (
              <a
                className={chipVariants({ variant: "default" })}
                href={`https://discord.com/channels/${props.guildId}/${firstChannel}`}
                target="_blank"
                rel="noreferrer"
              >
                Open Discord
              </a>
            )}
          </div>
        </div>
      </HeroPanel>
      {tracking ? <WhileYouWait onPick={props.onPick} /> : null}
      <div>
        <button
          type="button"
          className={chipVariants({ variant: "ghost" })}
          onClick={props.onBack}
        >
          Back
        </button>
      </div>
    </OnboardingShell>
  );
}

const SUGGESTED = [
  {
    extra: "competition",
    exampleId: COMPETITION_EXAMPLES[0]?.id,
    label: "Start a competition",
    detail: COMPETITION_EXAMPLES[0]?.label,
    action: "Start",
    icon: <Trophy size={20} />,
  },
  {
    extra: "report",
    exampleId: REPORT_EXAMPLES.find((example) => example.id === "games")?.id,
    label: "Set up a weekly report",
    detail: REPORT_EXAMPLES.find((example) => example.id === "games")?.label,
    action: "Set up",
    icon: <BarChart3 size={20} />,
  },
] as const;

function WhileYouWait(props: {
  onPick: (extra: ExtraChoice, exampleId: string) => void;
}) {
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} className="grid gap-2 px-1 sm:px-3">
      <h2 id={headingId} className={SECTION_HEADING}>
        While you wait
      </h2>
      <RowList aria-labelledby={headingId}>
        {SUGGESTED.map((suggestion) => {
          const { extra, exampleId, detail } = suggestion;
          return exampleId === undefined || detail === undefined ? null : (
            <SentenceRow
              key={extra}
              leading={<RowIcon>{suggestion.icon}</RowIcon>}
              sentence={<b>{suggestion.label}</b>}
              detail={detail}
              trailing={
                <button
                  type="button"
                  className={chipVariants({ variant: "default" })}
                  aria-label={suggestion.label}
                  onClick={() => {
                    props.onPick(extra, exampleId);
                  }}
                >
                  {suggestion.action}
                </button>
              }
            />
          );
        })}
      </RowList>
    </section>
  );
}
