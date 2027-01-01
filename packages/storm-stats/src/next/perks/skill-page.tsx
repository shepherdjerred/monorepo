import { itemPictureFile } from "@shepherdjerred/storm-theme/art";
import { Picture } from "@shepherdjerred/storm-stats/next/ui/picture.tsx";
import {
  PERK_PICTURES,
  perkPicture,
} from "@shepherdjerred/storm-stats/shared/next/perks/pictures.ts";
import { formatCount } from "@shepherdjerred/storm-stats/shared/format/format.ts";
import type { ReactNode } from "react";
import { Loaded } from "@shepherdjerred/loaded";
import { BarList, Panel } from "@shepherdjerred/storm-theme/react";
import { DataPanel } from "@shepherdjerred/storm-stats/next/ui/data-panel.tsx";
import { PlayerLink } from "@shepherdjerred/storm-stats/next/ui/entity-links.tsx";
import { QueryRegion } from "@shepherdjerred/storm-stats/next/ui/query-region.tsx";
import { useApiQuery } from "@shepherdjerred/storm-stats/web/api.ts";
import {
  PerkSkillResponseSchema,
  perkSkillApiUrl,
  type PerkSkillResponse,
} from "@shepherdjerred/storm-stats/shared/next/perks/skills-api.ts";
import { SKILLS_CATALOG } from "@shepherdjerred/storm-stats/shared/next/perks/skills-catalog.ts";
import type {
  SkillDefinition,
  SkillPerkDefinition,
} from "@shepherdjerred/storm-stats/shared/next/perks/skills-catalog-schema.ts";

const { tiers } = SKILLS_CATALOG;

/** How many have reached a level; null until it is known. */
type Reached = ((level: number) => number) | null;

const tierName = (level: number) =>
  tiers.findLast((tier) => tier.level <= level)?.name;

const reachedText = (players: number) =>
  players === 0 ? "Nobody yet" : formatCount(players, "player");

/** A perk or ability: its picture, name and what it does. */
function UnlockRow({
  id,
  name,
  description,
  held,
  children,
}: {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  /** False dims the row: nobody has it. */
  readonly held: boolean;
  readonly children?: ReactNode;
}) {
  const item = perkPicture(PERK_PICTURES.perks, id);
  return (
    <li className="statsUnlockRow" data-held={held}>
      <Picture file={itemPictureFile(item)} size={32} slot />
      <span className="statsUnlockText">
        <b>{name}</b>
        <span className="stormMuted">{description}</span>
      </span>
      {children}
    </li>
  );
}

function Unlocks({
  entries,
  reached,
}: {
  readonly entries: readonly {
    readonly id: string;
    readonly name: string;
    readonly description: string;
    readonly level: number;
  }[];
  readonly reached: Reached;
}) {
  return (
    <ul className="statsUnlockRows">
      {entries.map(({ id, name, description, level }) => {
        const players = reached?.(level);
        return (
          <UnlockRow
            key={id}
            id={id}
            name={name}
            description={description}
            held={players !== 0}
          >
            <span className="statsUnlockLevel">
              <b>Level {level}</b>
              {players === undefined ? null : (
                <span className="stormMuted">{reachedText(players)}</span>
              )}
            </span>
          </UnlockRow>
        );
      })}
    </ul>
  );
}

function Specializations({
  perks,
  kind,
  title,
  reached,
}: {
  readonly perks: readonly SkillPerkDefinition[];
  readonly kind: SkillPerkDefinition["kind"];
  readonly title: string;
  readonly reached: Reached;
}) {
  const choices = perks.filter((perk) => perk.kind === kind);
  const level = choices[0]?.level;
  if (level === undefined) return null;
  const players = reached?.(level);
  return (
    <div className="statsSpecialization">
      <div className="statsSpecializationTitle">
        <h3>
          {title}, at level {level}
        </h3>
        {players === undefined ? null : (
          <span className="stormMuted">
            {players === 0
              ? "Nobody yet"
              : `${formatCount(players, "player")} can choose`}
          </span>
        )}
      </div>
      <ul className="statsUnlockRows">
        {choices.map((choice) => (
          <UnlockRow key={choice.id} {...choice} held={players !== 0} />
        ))}
      </ul>
    </div>
  );
}

function Standings({
  skill,
  data,
}: {
  readonly skill: SkillDefinition;
  readonly data: PerkSkillResponse;
}) {
  const { best, mastery } = data;
  return (
    <div className="statsPerksPair">
      <DataPanel
        title={`Best at ${skill.name.toLowerCase()}`}
        variant="minor"
        hasData={best.length > 0}
      >
        <ol className="statsRows">
          {best.map(({ player, level }) => (
            <li key={player.uuid}>
              <span className="statsRowName">
                <PlayerLink {...player} />
              </span>
              <span>
                <span className="stormMuted">{tierName(level)}</span>{" "}
                <b>{level}</b>
              </span>
            </li>
          ))}
        </ol>
      </DataPanel>
      <DataPanel
        title={`Mastery, ${String(mastery.players)} most-played players`}
        variant="minor"
        hasData={mastery.players > 0}
      >
        <BarList
          rows={tiers.map(({ name }, index) => ({
            key: name,
            label: name,
            value: mastery.tiers[index] ?? 0,
          }))}
        />
      </DataPanel>
    </div>
  );
}

export function SkillPage({ skill }: { readonly skill: SkillDefinition }) {
  const query = useApiQuery(perkSkillApiUrl(skill.id), PerkSkillResponseSchema);
  const data = Loaded.getOrElse(query.state, undefined);
  const reached: Reached =
    data === undefined
      ? null
      : (level) => {
          const step = data.reached.find((entry) => entry.level === level);
          if (step === undefined)
            throw new Error(`No count for level ${String(level)}`);
          return step.players;
        };
  return (
    <>
      <p className="statsSummary">{skill.summary}</p>
      <QueryRegion query={query} label="Loading players">
        {(loaded) => <Standings skill={skill} data={loaded} />}
      </QueryRegion>
      <Panel title="Always on" flush>
        <Unlocks
          entries={skill.perks.filter(({ kind }) => kind === "constant")}
          reached={reached}
        />
      </Panel>
      <Panel title="Abilities" note="Equip one" flush>
        <Unlocks entries={skill.abilities} reached={reached} />
      </Panel>
      <Panel title="Specializations" note="Pick one from each" flush>
        <div className="statsSpecializations">
          <Specializations
            title="First"
            kind="specialization_1"
            perks={skill.perks}
            reached={reached}
          />
          <Specializations
            title="Second"
            kind="specialization_2"
            perks={skill.perks}
            reached={reached}
          />
        </div>
      </Panel>
    </>
  );
}
