import { useMemo } from "react";
import {
  usePageSearch,
  useSearchText,
  useSearchWrite,
} from "#client/routes/navigation.tsx";
import { projectsSearch, ProjectSortSchema } from "#client/routes/search.ts";
import { RouterLink } from "@shepherdjerred/console-client";
import { ArrowDownAZ, ArrowUpAZ, Hash } from "lucide-react";
import type { z } from "zod";
import {
  DataTable,
  FigureStrip,
  FilterBar,
  Select,
  type PickerOption,
} from "@shepherdjerred/console-ui";
import { useShell } from "#client/shell/shell-context.ts";
import { Swatch } from "#client/ui/ui.tsx";

type ProjectSort = z.infer<typeof ProjectSortSchema>;

const projectSortOptions: (PickerOption & { value: ProjectSort })[] = [
  { value: "name-asc", label: "Name (A–Z)", icon: <ArrowDownAZ size={14} /> },
  { value: "name-desc", label: "Name (Z–A)", icon: <ArrowUpAZ size={14} /> },
  { value: "slug", label: "Slug", icon: <Hash size={14} /> },
];

export function Projects() {
  const { bootstrap } = useShell();
  const current = usePageSearch(projectsSearch);
  const write = useSearchWrite();
  const search = useSearchText(current.q ?? "", (value) => {
    write({ q: value === "" ? undefined : value }, { replace: true });
  });
  const query = search.text;
  const sort: ProjectSort = current.sort ?? "name-asc";

  const active = useMemo(
    () => bootstrap.projects.filter(({ archivedAt }) => archivedAt === null),
    [bootstrap.projects],
  );
  const projects = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return active
      .filter(
        (project) =>
          needle === "" ||
          project.name.toLowerCase().includes(needle) ||
          project.slug.toLowerCase().includes(needle) ||
          project.description.toLowerCase().includes(needle),
      )
      .toSorted((a, b) => {
        switch (sort) {
          case "name-asc": {
            return a.name.localeCompare(b.name) || a.slug.localeCompare(b.slug);
          }
          case "name-desc": {
            return b.name.localeCompare(a.name) || a.slug.localeCompare(b.slug);
          }
          case "slug": {
            return a.slug.localeCompare(b.slug);
          }
          default: {
            const exhaustive: never = sort;
            return exhaustive;
          }
        }
      });
  }, [active, query, sort]);

  return (
    <>
      <FigureStrip
        label="Project summary"
        figures={[
          { label: "Active", value: active.length },
          {
            label: "Archived",
            value: bootstrap.projects.length - active.length,
          },
        ]}
      />
      <FilterBar
        search={{
          id: "projects-search",
          label: "Search projects",
          placeholder: "Search projects…",
          value: query,
          onChange: search.change,
        }}
        count={{
          shown: projects.length,
          total: active.length,
          noun: { one: "project", other: "projects" },
        }}
        end={
          <Select
            id="projects-sort"
            label="Sort projects"
            value={sort}
            options={projectSortOptions}
            onValueChange={(value) => {
              const nextSort = ProjectSortSchema.parse(value);
              write({ sort: nextSort === "name-asc" ? undefined : nextSort });
            }}
          />
        }
      />
      <DataTable
        caption="Projects"
        hideCaption
        stack
        rows={projects}
        rowKey={(project) => project.id}
        rowLabel={(project) => project.name}
        emptyMessage="No projects match."
        columns={[
          {
            key: "name",
            header: "Project",
            render: (project) => (
              <span className="cell-mark">
                <Swatch color={project.color} />
                <RouterLink href={`/projects/${project.slug}`}>
                  {project.name}
                </RouterLink>
              </span>
            ),
          },
          {
            key: "slug",
            header: "Slug",
            render: (project) => <code>{project.slug}</code>,
          },
          {
            key: "description",
            header: "Description",
            fill: true,
            render: (project) =>
              project.description || "Explore issues and move work forward.",
          },
        ]}
      />
    </>
  );
}
