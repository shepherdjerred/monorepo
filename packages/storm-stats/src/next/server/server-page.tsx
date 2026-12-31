import { NotBuiltYet } from "@shepherdjerred/storm-stats/next/ui/not-built.tsx";
import { PageHeader } from "@shepherdjerred/storm-stats/next/ui/page-header.tsx";
import { SideNavLayout } from "@shepherdjerred/storm-stats/next/ui/page-sections.tsx";
import { useServerAddress } from "./address.ts";
import { ComingBack } from "./coming-back.tsx";
import { Community } from "./community.tsx";
import { Compare } from "./compare.tsx";
import { History } from "./history.tsx";
import { NewPlayers } from "./new-players.tsx";
import { serverSections, type ServerSectionId } from "./sections.ts";
import "./server.css";

function Activity() {
  return (
    <>
      <Compare />
      <History />
    </>
  );
}

const SECTIONS: Readonly<Record<ServerSectionId, () => React.ReactNode>> = {
  activity: Activity,
  "new-players": NewPlayers,
  "coming-back": ComingBack,
  community: Community,
  health: () => <NotBuiltYet title="Health" />,
};

export function ServerPage() {
  const { section } = useServerAddress();
  const current = serverSections.find(({ id }) => id === section);
  const Content = SECTIONS[section ?? "activity"];
  const link = ({ id, label }: (typeof serverSections)[number]) => ({
    // The address without a fragment is the activity section.
    href: id === "activity" && section === null ? "/server" : `/server#${id}`,
    label,
  });
  return (
    <SideNavLayout
      title="Server and trends"
      header={<PageHeader title={current?.label ?? "Server and trends"} />}
      groups={[
        {
          label: "Trends",
          links: serverSections
            .filter(({ id }) => id !== "health")
            .map((entry) => link(entry)),
        },
        {
          label: "Server",
          links: serverSections
            .filter(({ id }) => id === "health")
            .map((entry) => link(entry)),
        },
      ]}
    >
      <Content />
    </SideNavLayout>
  );
}
