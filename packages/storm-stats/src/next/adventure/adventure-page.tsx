import type { ReactNode } from "react";
import { PageHeader } from "@shepherdjerred/storm-stats/next/ui/page-header.tsx";
import {
  SideNavLayout,
  sectionGroup,
  useCurrentSection,
} from "@shepherdjerred/storm-stats/next/ui/page-sections.tsx";
import { itemPictureFile } from "@shepherdjerred/storm-theme/art";
import { ServerFirsts } from "./firsts.tsx";
import { Mobs, MobsGlance } from "./mobs.tsx";
import { Quests } from "./quests.tsx";
import { Records } from "./records.tsx";
import { adventureSections } from "./sections.ts";
import { Shards } from "./shards.tsx";
import { Spells } from "./spells.tsx";
import { JustUnlocked, Unlocks } from "./unlocks.tsx";
import "./adventure.css";

const EVERYTHING = {
  label: "Everything",
  picture: itemPictureFile("filled_map"),
};

const SECTIONS: Readonly<
  Record<(typeof adventureSections)[number]["id"], () => ReactNode>
> = {
  unlocks: Unlocks,
  shards: Shards,
  spells: Spells,
  quests: Quests,
  mobs: Mobs,
};

function Everything() {
  return (
    <>
      <ServerFirsts />
      <JustUnlocked />
      <Records />
      <MobsGlance />
    </>
  );
}

export function AdventurePage() {
  const section = useCurrentSection(adventureSections);
  const Content = section === null ? Everything : SECTIONS[section.id];
  return (
    <SideNavLayout
      title="Adventure"
      header={<PageHeader title={section?.label ?? "Adventure"} />}
      groups={[sectionGroup("/adventure", adventureSections, EVERYTHING)]}
    >
      <Content />
    </SideNavLayout>
  );
}
