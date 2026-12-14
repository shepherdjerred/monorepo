/**
 * Attack Surface Map page (`/security/$project`) and module index (`/security`).
 */
import {
  Button,
  FigureStrip,
  FilterBar,
  HeaderBar,
  Section,
  State,
} from "@shepherdjerred/console-ui";
import {
  useRouteSearch,
  useSearchUpdate,
} from "@shepherdjerred/console-client";
import { Loaded } from "@shepherdjerred/loaded/index.ts";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { FolderPlusIcon, PlusIcon } from "lucide-react";
import { useState } from "react";
import {
  EXPOSURE_LEVELS,
  POINT_STATUSES,
  SECURITY_LANES,
  TILE_TONES,
} from "#shared/contract.ts";
import {
  actingActor,
  attackSurfaceMapQuery,
  pointsQuery,
  projectsQuery,
  viewerQuery,
} from "#client/api.ts";
import {
  ProjectFormDialog,
  SubmoduleFormDialog,
} from "#client/dialogs/dialogs.tsx";
import {
  EXPOSURE_LABEL,
  laneLabel,
  POINT_STATUS_LABEL,
} from "#client/format.ts";
import {
  LaneDrawerSheet,
  type LaneDrawerTarget,
} from "#client/lane-drawer.tsx";
import { SecurityProjectShell } from "#client/layout.tsx";
import { projectSurfacePath } from "#client/paths.ts";
import { PointFormDialog } from "#client/dialogs/point-dialog.tsx";
import { PointInspectorSheet } from "#client/point-sheet.tsx";
import { securitySurfaceSearch } from "#client/search.ts";
import {
  AttackSurfaceMatrix,
  surfaceFigures,
  type SurfaceFilterState,
} from "#client/surface-matrix.tsx";
import {
  SecurityLoadError,
  SecurityRefreshWarning,
  TileToneLegendItem,
} from "#client/ui.tsx";

export function ProjectSurfacePage({
  projectSlug,
}: {
  readonly projectSlug: string;
}): React.JSX.Element {
  const search = useRouteSearch(securitySurfaceSearch);
  const updateSearch = useSearchUpdate();
  const [addPointOpen, setAddPointOpen] = useState(false);
  const [addSubmoduleOpen, setAddSubmoduleOpen] = useState(false);
  const [drawerTarget, setDrawerTarget] = useState<LaneDrawerTarget | null>(
    null,
  );

  const surfaceQuery = useQuery(attackSurfaceMapQuery(projectSlug));
  const surface = Loaded.fromQueryOutcome(surfaceQuery);
  const pointsResult = useQuery(pointsQuery({ projectSlug, limit: 1000 }));
  const allPoints =
    Loaded.getOrElse(Loaded.fromQueryOutcome(pointsResult), null) ?? [];
  const viewerResult = useQuery(viewerQuery());
  const actor = actingActor(
    Loaded.getOrElse(Loaded.fromQueryOutcome(viewerResult), null),
  );

  const mapData = Loaded.getOrElse(surface, null);
  const selectedPointId = search.point ?? null;

  const filter: SurfaceFilterState = {
    q: search.q ?? "",
    exposure: search.exposure ?? "",
    status: search.status ?? "",
    lane: search.lane ?? "",
    onlyWithFindings: search.findings === "1",
  };
  const hasFilters =
    filter.q !== "" ||
    filter.exposure !== "" ||
    filter.status !== "" ||
    filter.lane !== "" ||
    filter.onlyWithFindings;

  const selectPoint = (pointId: string | null) => {
    updateSearch({ point: pointId ?? undefined }, { replace: true });
  };

  const submoduleRefs =
    mapData?.submodules.map((sub) => ({ slug: sub.slug, name: sub.name })) ??
    [];

  return (
    <SecurityProjectShell
      projectSlug={projectSlug}
      tab="surface"
      {...(mapData === null
        ? {}
        : {
            title: mapData.project.name,
            counts: {
              findings: mapData.project.openFindingCount,
              scans: mapData.project.scanCount,
              learnings: mapData.project.learningCount,
            },
          })}
      actions={
        <Button
          type="button"
          variant="primary"
          onClick={() => {
            setAddPointOpen(true);
          }}
        >
          <PlusIcon aria-hidden="true" />
          Add point
        </Button>
      }
    >
      <title>{`${mapData?.project.name ?? projectSlug} · Security · Hub`}</title>
      <LoadingBlock
        values={{ surface }}
        fallback={<State kind="loading">Loading attack surface map…</State>}
        renderError={(errors) => (
          <SecurityLoadError
            message={`Attack surface unavailable: ${Loaded.messageOf(errors[0].error)}`}
            fetching={surface.fetching}
            retry={() => {
              void surfaceQuery.refetch();
            }}
          />
        )}
      >
        {({ surface: map }, meta) => (
          <>
            <SecurityRefreshWarning errors={meta.errors} />
            <FigureStrip
              label="Attack surface summary"
              figures={surfaceFigures(map.kpis)}
            />
            <Section
              title="Attack surface map"
              count={map.submodules.length}
              actions={
                <Button
                  type="button"
                  onClick={() => {
                    setAddSubmoduleOpen(true);
                  }}
                >
                  <FolderPlusIcon aria-hidden="true" />
                  Add submodule
                </Button>
              }
            >
              <div className="sec-legend" aria-label="Tile status legend">
                {TILE_TONES.map((tone) => (
                  <TileToneLegendItem key={tone} tone={tone} />
                ))}
              </div>
              <FilterBar
                search={{
                  label: "Search submodules or points",
                  placeholder: "Filter submodules, titles, files…",
                  value: filter.q,
                  onChange: (value) => {
                    updateSearch(
                      { q: value === "" ? undefined : value },
                      { replace: true },
                    );
                  },
                }}
                filters={
                  <>
                    <select
                      aria-label="Exposure filter"
                      className="ui-field-control"
                      value={filter.exposure}
                      onChange={(event) => {
                        const value = event.currentTarget.value;
                        updateSearch(
                          { exposure: value === "" ? undefined : value },
                          { replace: true },
                        );
                      }}
                    >
                      <option value="">All exposure</option>
                      {EXPOSURE_LEVELS.map((level) => (
                        <option key={level} value={level}>
                          {EXPOSURE_LABEL[level]}
                        </option>
                      ))}
                    </select>
                    <select
                      aria-label="Point status filter"
                      className="ui-field-control"
                      value={filter.status}
                      onChange={(event) => {
                        const value = event.currentTarget.value;
                        updateSearch(
                          { status: value === "" ? undefined : value },
                          { replace: true },
                        );
                      }}
                    >
                      <option value="">All statuses</option>
                      {POINT_STATUSES.map((status) => (
                        <option key={status} value={status}>
                          {POINT_STATUS_LABEL[status]}
                        </option>
                      ))}
                    </select>
                    <select
                      aria-label="Lane filter"
                      className="ui-field-control"
                      value={filter.lane}
                      onChange={(event) => {
                        const value = event.currentTarget.value;
                        updateSearch(
                          { lane: value === "" ? undefined : value },
                          { replace: true },
                        );
                      }}
                    >
                      <option value="">All lanes</option>
                      {SECURITY_LANES.map((lane) => (
                        <option key={lane} value={lane}>
                          {laneLabel(lane)}
                        </option>
                      ))}
                    </select>
                    <Button
                      type="button"
                      aria-pressed={filter.onlyWithFindings}
                      onClick={() => {
                        updateSearch(
                          {
                            findings: filter.onlyWithFindings ? undefined : "1",
                          },
                          { replace: true },
                        );
                      }}
                    >
                      Only with findings
                    </Button>
                  </>
                }
                active={hasFilters}
                onClear={() => {
                  updateSearch(
                    {
                      q: undefined,
                      exposure: undefined,
                      status: undefined,
                      lane: undefined,
                      findings: undefined,
                    },
                    { replace: true },
                  );
                }}
              />
              <AttackSurfaceMatrix
                submodules={map.submodules}
                filter={filter}
                selectedPointId={selectedPointId}
                onSelectPoint={(id) => {
                  selectPoint(id);
                }}
                onOpenLaneDrawer={(target) => {
                  setDrawerTarget(target);
                }}
              />
            </Section>
          </>
        )}
      </LoadingBlock>

      <PointInspectorSheet
        pointId={selectedPointId}
        onClose={() => {
          selectPoint(null);
        }}
        onSelectPoint={(id) => {
          selectPoint(id);
        }}
        actor={actor}
        projectSlug={projectSlug}
        allPoints={allPoints}
        submodules={submoduleRefs}
      />
      <LaneDrawerSheet
        target={drawerTarget}
        onClose={() => {
          setDrawerTarget(null);
        }}
        onSelectPoint={(id) => {
          selectPoint(id);
        }}
      />
      <PointFormDialog
        open={addPointOpen}
        onOpenChange={setAddPointOpen}
        actor={actor}
        projectSlug={projectSlug}
        submodules={submoduleRefs}
      />
      <SubmoduleFormDialog
        open={addSubmoduleOpen}
        onOpenChange={setAddSubmoduleOpen}
        actor={actor}
        projectSlug={projectSlug}
      />
    </SecurityProjectShell>
  );
}

export function SecurityIndexPage(): React.JSX.Element {
  const navigate = useNavigate();
  const [newProjectOpen, setNewProjectOpen] = useState(false);
  const query = useQuery(projectsQuery());
  const projects = Loaded.fromQueryOutcome(query);
  const viewerResult = useQuery(viewerQuery());
  const actor = actingActor(
    Loaded.getOrElse(Loaded.fromQueryOutcome(viewerResult), null),
  );

  const loadedProjects = Loaded.getOrElse(projects, null);
  const firstProject =
    loadedProjects === null || loadedProjects.length === 0
      ? undefined
      : [...loadedProjects].toSorted(
          (left, right) =>
            right.pointCount - left.pointCount ||
            left.slug.localeCompare(right.slug),
        )[0];

  if (firstProject !== undefined) {
    return <ProjectSurfacePage projectSlug={firstProject.slug} />;
  }

  return (
    <main>
      <title>Security · Hub</title>
      <HeaderBar
        title="Security"
        titleId="main-heading"
        actions={
          <Button
            type="button"
            variant="primary"
            onClick={() => {
              setNewProjectOpen(true);
            }}
          >
            <PlusIcon aria-hidden="true" />
            New project
          </Button>
        }
      />
      <LoadingBlock
        values={{ projects }}
        fallback={<State kind="loading">Loading security projects…</State>}
        renderError={(errors) => (
          <SecurityLoadError
            message={`Security projects unavailable: ${Loaded.messageOf(errors[0].error)}`}
            fetching={projects.fetching}
            retry={() => {
              void query.refetch();
            }}
          />
        )}
      >
        {(_data, meta) => (
          <>
            <SecurityRefreshWarning errors={meta.errors} />
            <State
              kind="empty"
              action={
                <Button
                  type="button"
                  variant="primary"
                  onClick={() => {
                    setNewProjectOpen(true);
                  }}
                >
                  <PlusIcon aria-hidden="true" />
                  New project
                </Button>
              }
            >
              No security projects yet. Create one to start mapping its attack
              surface and findings.
            </State>
          </>
        )}
      </LoadingBlock>
      <ProjectFormDialog
        open={newProjectOpen}
        onOpenChange={setNewProjectOpen}
        actor={actor}
        onSaved={(created) => {
          void navigate({ href: projectSurfacePath(created.slug) });
        }}
      />
    </main>
  );
}
