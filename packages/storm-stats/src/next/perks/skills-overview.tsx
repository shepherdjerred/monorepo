import { iconFile } from "@shepherdjerred/storm-theme/art";
import { Picture } from "@shepherdjerred/storm-stats/next/ui/picture.tsx";
import { Panel, Tooltip } from "@shepherdjerred/storm-theme/react";
import { QueryRegion } from "@shepherdjerred/storm-stats/next/ui/query-region.tsx";
import { SiteLink } from "@shepherdjerred/storm-stats/next/ui/site-link.tsx";
import { useApiQuery } from "@shepherdjerred/storm-stats/web/api.ts";
import { PlayerAvatar } from "@shepherdjerred/storm-stats/web/player-head.tsx";
import {
  PERK_SKILLS_API_PATH,
  PerkSkillsResponseSchema,
  type PerkSkillsResponse,
} from "@shepherdjerred/storm-stats/shared/next/perks/skills-api.ts";
import { SKILLS_CATALOG } from "@shepherdjerred/storm-stats/shared/next/perks/skills-catalog.ts";

const NAMES = new Map<string, string>(
  SKILLS_CATALOG.skills.map(({ id, name }) => [id, name]),
);

function Skills({ data }: { readonly data: PerkSkillsResponse }) {
  const best = new Map<string, PerkSkillsResponse["skills"][number]["best"]>(
    data.skills.map((entry) => [entry.skill, entry.best]),
  );
  return (
    <Panel title="Skills" note="Earned by playing. Best level, and who has it">
      {SKILLS_CATALOG.categories.map(({ id, name, skills }) => (
        <div key={id} className="statsSkillGroup">
          <h3>{name}</h3>
          <ul>
            {skills.map((skill) => {
              const holder = best.get(skill);
              return (
                <li className="statsSkillCard" key={skill}>
                  <Picture file={iconFile(skill)} size={32} slot />
                  <span className="statsSkillText">
                    <SiteLink href={`/perks/${skill}`}>
                      {NAMES.get(skill)}
                    </SiteLink>
                    {holder === null || holder === undefined ? (
                      <span className="stormMuted">Nobody yet</span>
                    ) : (
                      <b>{holder.level}</b>
                    )}
                  </span>
                  {holder === null || holder === undefined ? null : (
                    <Tooltip content={holder.player.name}>
                      <SiteLink
                        className="statsEntity statsSkillHolder"
                        href={`/player/${holder.player.uuid}`}
                      >
                        <PlayerAvatar
                          seed={holder.player.uuid}
                          skinHash={holder.player.skinHash}
                        />
                        <span className="statsSkillName">
                          {holder.player.name}
                        </span>
                      </SiteLink>
                    </Tooltip>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </Panel>
  );
}

export function SkillsOverview() {
  const query = useApiQuery(PERK_SKILLS_API_PATH, PerkSkillsResponseSchema);
  return (
    <QueryRegion query={query} label="Loading skills">
      {(data) => <Skills data={data} />}
    </QueryRegion>
  );
}
