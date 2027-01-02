import { useServerAddress } from "./address.ts";
import { ComingBack } from "./coming-back.tsx";
import { Community } from "./community.tsx";
import { Compare } from "./compare.tsx";
import { Health } from "./health.tsx";
import { History } from "./history.tsx";
import { ServerLayout } from "./layout.tsx";
import { NewPlayers } from "./new-players.tsx";
import { serverSections, type ServerSectionId } from "./sections.ts";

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
  health: Health,
};

export function ServerPage() {
  const { section } = useServerAddress();
  const current = serverSections.find(({ id }) => id === section);
  const Content = SECTIONS[section ?? "activity"];
  return (
    <ServerLayout
      title={current?.label ?? "Server and trends"}
      section={section}
    >
      <Content />
    </ServerLayout>
  );
}
