import { useRouter } from "@tanstack/react-router";
import { Select } from "@shepherdjerred/storm-theme/react";
import { iconFile } from "@shepherdjerred/storm-theme/art";
import {
  STORM_SKILLS,
  type StormSkill,
} from "@shepherdjerred/storm-stats/shared/contract.ts";
import {
  LEADERBOARDS_API,
  LeaderboardSchema,
  type BoardId,
} from "@shepherdjerred/storm-stats/shared/next/leaderboards.ts";
import { PageHeader } from "@shepherdjerred/storm-stats/next/ui/page-header.tsx";
import {
  SideNavLayout,
  type SideGroup,
} from "@shepherdjerred/storm-stats/next/ui/page-sections.tsx";
import { Picture } from "@shepherdjerred/storm-stats/next/ui/picture.tsx";
import { QueryRegion } from "@shepherdjerred/storm-stats/next/ui/query-region.tsx";
import { useApiQuery } from "@shepherdjerred/storm-stats/web/api.ts";
import { formatTitleIdentifier } from "@shepherdjerred/storm-stats/shared/format/format.ts";
import { boardHref, useBoardAddress } from "./address.ts";
import { Board } from "./board.tsx";
import { BOARDS, BOARD_GROUPS } from "./boards.ts";
import { FindPlayer } from "./find-player.tsx";
import "./leaderboards.css";

function groups(
  board: BoardId,
  skill: StormSkill,
  current: string,
): SideGroup[] {
  return BOARD_GROUPS.map(({ label, boards }) => ({
    label,
    links: boards.map((id) => ({
      href: id === board ? current : boardHref(id, skill),
      label: BOARDS[id].label,
      picture: BOARDS[id].picture,
    })),
  }));
}

function SkillPicker({ skill }: { readonly skill: StormSkill }) {
  const router = useRouter();
  return (
    <Select
      label="Skill"
      value={skill}
      width="180px"
      options={STORM_SKILLS.map((id) => ({
        value: id,
        label: formatTitleIdentifier(id),
        icon: <img src={`/storm/${iconFile(id)}`} alt="" width="16" />,
      }))}
      onChange={(next) => {
        void router.navigate({
          href: boardHref("skills", next),
          resetScroll: false,
        });
      }}
    />
  );
}

export function LeaderboardsPage() {
  const { board, skill, whole, current } = useBoardAddress();
  const bySkill = board === "skills";
  const info = BOARDS[board];
  const name = bySkill ? formatTitleIdentifier(skill) : info.label;
  const api = LEADERBOARDS_API.replace(":board", board);
  const query = useApiQuery(
    bySkill ? `${api}?skill=${skill}` : api,
    LeaderboardSchema,
  );
  return (
    <SideNavLayout
      title="Leaderboards"
      header={
        <PageHeader
          title={
            whole ? (
              "Leaderboards"
            ) : (
              <span className="leaderboardsTitle">
                <Picture
                  file={bySkill ? iconFile(skill) : info.picture}
                  size={32}
                  slot
                />
                {name}
              </span>
            )
          }
        >
          {bySkill ? <SkillPicker skill={skill} /> : null}
          {info.allTime === true ? (
            <span className="leaderboardsAllTime">All time</span>
          ) : null}
        </PageHeader>
      }
      groups={groups(board, skill, current)}
    >
      <QueryRegion query={query} label="Loading the leaderboard">
        {({ rows }) => (
          <Board rows={rows} board={info} name={name} named={whole} />
        )}
      </QueryRegion>
      <FindPlayer />
    </SideNavLayout>
  );
}
