import { getRouteApi } from "@tanstack/react-router";
import { Tabs } from "@shepherdjerred/storm-theme/react";
import { NotBuiltYet } from "@shepherdjerred/storm-stats/next/ui/not-built.tsx";
import { PageHeader } from "@shepherdjerred/storm-stats/next/ui/page-header.tsx";
import { useCurrentSection } from "@shepherdjerred/storm-stats/next/ui/page-sections.tsx";
import { profileSections } from "./sections.ts";
import "./players.css";

const route = getRouteApi("/player/$id");

/** The tabs that keep their old `?tab=` addresses. */
const TABS = [
  { id: "history", label: "Sessions" },
  { id: "compare", label: "Compare" },
] as const;

export function PlayerPage() {
  const { id } = route.useParams();
  const { tab } = route.useSearch();
  const section = useCurrentSection(profileSections);
  const path = `/player/${encodeURIComponent(id)}`;
  const current = TABS.find((item) => item.id === tab) ?? section;
  return (
    <>
      <PageHeader />
      <Tabs
        label="Player sections"
        current={current?.id ?? "overview"}
        items={[
          { id: "overview", label: "Overview", href: path },
          ...profileSections.map((item) => ({
            ...item,
            href: `${path}#${item.id}`,
          })),
          ...TABS.map((item) => ({ ...item, href: `${path}?tab=${item.id}` })),
        ]}
      />
      <NotBuiltYet title={current?.label ?? "Overview"} />
    </>
  );
}
