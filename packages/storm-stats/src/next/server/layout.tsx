/** The side list shared by the server pages and the staff pages under them. */
import { useContext, type ReactNode } from "react";
import { PageHeader } from "@shepherdjerred/storm-stats/next/ui/page-header.tsx";
import { SideNavLayout } from "@shepherdjerred/storm-stats/next/ui/page-sections.tsx";
import {
  MODERATION_LINK,
  STAFF_LINKS,
} from "@shepherdjerred/storm-stats/next/frame/sections.ts";
import { ViewerRoleContext } from "@shepherdjerred/storm-stats/web/api.ts";
import { serverSections, type ServerSectionId } from "./sections.ts";
import { useForumViewer } from "@shepherdjerred/storm-stats/web/forum.ts";
import "./server.css";

export function ServerLayout({
  title,
  section = null,
  children,
}: {
  readonly title: string;
  /** The open section, when the address names one. */
  readonly section?: ServerSectionId | null;
  readonly children: ReactNode;
}) {
  const staff = useContext(ViewerRoleContext) === "staff";
  // Moderation is for forum moderators, as in the frame's own links.
  const forum = useForumViewer();
  const moderator = forum.data?.canView === true && !forum.isError;
  const link = ({ id, label }: (typeof serverSections)[number]) => ({
    // The address without a fragment is the activity section.
    href: id === "activity" && section === null ? "/server" : `/server#${id}`,
    label,
  });
  return (
    <SideNavLayout
      title="Server and trends"
      header={<PageHeader title={title} />}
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
        // Staff links and Moderation are granted separately, as in the top bar.
        ...(staff || moderator
          ? [
              {
                label: "Staff",
                links: [
                  ...(staff ? STAFF_LINKS : []),
                  ...(moderator ? [MODERATION_LINK] : []),
                ].map(({ href, title: name }) => ({ href, label: name })),
              },
            ]
          : []),
      ]}
    >
      {children}
    </SideNavLayout>
  );
}
