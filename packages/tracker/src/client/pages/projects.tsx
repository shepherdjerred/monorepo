import { useMemo } from "react";
import { Link, useSearchParams } from "react-router";
import { ArrowDownAZ, ArrowUpAZ, Hash } from "lucide-react";
import { z } from "zod";
import {
  DataTable,
  FigureStrip,
  FilterBar,
  Select,
  type PickerOption,
} from "@shepherdjerred/console-ui";
import { useShell } from "#client/shell/shell-context.ts";
import { Swatch } from "#client/ui/ui.tsx";
import { withSearchParam } from "./search-params.ts";

const ProjectSortSchema = z.enum(["name-asc", "name-desc", "slug"]);
type ProjectSort = z.infer<typeof ProjectSortSchema>;

const projectSortOptions: (PickerOption & { value: ProjectSort })[] = [
  { value: "name-asc", label: "Name (A–Z)", icon: <ArrowDownAZ size={14} /> },
  { value: "name-desc", label: "Name (Z–A)", icon: <ArrowUpAZ size={14} /> },
  { value: "slug", label: "Slug", icon: <Hash size={14} /> },
];

export function Projects() {
  const { bootstrap } = useShell();
  const [params, setParams] = useSearchParams();
  const query = params.get("q") ?? "";
  const parsedSort = ProjectSortSchema.safeParse(params.get("sort"));
  const sort: ProjectSort = parsedSort.success ? parsedSort.data : "name-asc";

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
          onChange: (value) => {
            setParams(withSearchParam(params, "q", value), {
              replace: true,
              preventScrollReset: true,
            });
          },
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
              setParams(withSearchParam(params, "sort", nextSort, "name-asc"), {
                preventScrollReset: true,
              });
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
                <Link to={`/projects/${project.slug}`}>{project.name}</Link>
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
