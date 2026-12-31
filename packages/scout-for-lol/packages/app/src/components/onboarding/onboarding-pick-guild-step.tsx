import type { DiscordGuildId } from "@scout-for-lol/data";
import { chipVariants } from "@scout-for-lol/design-system/components/surfaces/chip";
import { Panel } from "@scout-for-lol/design-system/components/surfaces/panel";
import { RowList } from "@scout-for-lol/design-system/domain/rows/row-list";
import { SentenceRow } from "@scout-for-lol/design-system/domain/rows/sentence-row";
import { ConsumerGuildAvatar } from "#src/components/consumer-guild-avatar.tsx";
import { OnboardingShell } from "#src/components/onboarding/onboarding-shell.tsx";

type Guild = {
  id: DiscordGuildId;
  name: string;
  icon: string | null;
  isOwner: boolean;
};

export function OnboardingPickGuildStep(props: {
  guilds: Guild[];
  onSelect: (guildId: DiscordGuildId) => void;
  onBack: () => void;
  onSkip: () => void;
}) {
  return (
    <OnboardingShell title="Which server?" onSkip={props.onSkip}>
      <Panel className="p-3 sm:p-5">
        <RowList aria-label="Servers">
          {props.guilds.map((g) => (
            <SentenceRow
              key={g.id}
              leading={
                <ConsumerGuildAvatar
                  name={g.name}
                  guildId={g.id}
                  icon={g.icon}
                  size="compact"
                />
              }
              sentence={<b>{g.name}</b>}
              {...(g.isOwner ? { detail: "Owner" } : {})}
              href={`/app/welcome?guild=${g.id}`}
              onClick={(event) => {
                event.preventDefault();
                props.onSelect(g.id);
              }}
            />
          ))}
        </RowList>
      </Panel>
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
