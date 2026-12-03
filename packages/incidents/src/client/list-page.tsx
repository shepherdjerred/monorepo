import {
  ButtonLink,
  Chip,
  Field,
  FigureStrip,
  FilterBar,
  NavTabs,
  Section,
  State,
  type Figure,
} from "@shepherdjerred/console-ui";
import { Loaded } from "@shepherdjerred/loaded/index.ts";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useQuery } from "@tanstack/react-query";
import { PlusIcon } from "lucide-react";
import { useMemo } from "react";
import { Link, useSearchParams } from "react-router";
import {
  INCIDENT_SYSTEMS,
  IncidentKindSchema,
  IncidentSystemSchema,
  isOpenStatus,
  ListIncidentsInputSchema,
  type IncidentSummary,
  type ListIncidentsInput,
} from "#shared/contract.ts";
import { actingActor, incidentListQuery, viewerQuery } from "#client/api.ts";
import {
  IncidentLoadError,
  IncidentRefreshWarning,
} from "#client/data-status.tsx";
import {
  describeCommand,
  formatAge,
  KIND_LABEL,
  sortIncidents,
  systemLabel,
} from "#client/format.ts";
import { useIncidentStream, useNow } from "#client/live.ts";
import { INCIDENTS_BASE_PATH, incidentPath } from "#client/paths.ts";
import {
  ActingAs,
  IncidentsHeading,
  IncidentStateCells,
  IncidentTableFrame,
  LiveStatus,
} from "#client/ui.tsx";
import "./incidents.css";

export type ListPreset = "open" | "maintenance" | "history";

const PRESETS: Readonly<
  Record<
    ListPreset,
    { readonly title: string; readonly filter: ListIncidentsInput }
  >
> = {
  open: { title: "Open incidents", filter: { state: "open" } },
  maintenance: {
    title: "Maintenance",
    filter: { state: "open", kind: "maintenance" },
  },
  history: { title: "Incident history", filter: { state: "resolved" } },
};

const StateParamSchema = ListIncidentsInputSchema.shape.state.unwrap();

/**
 * The `kind` search param for "All kinds". It is explicit rather than an
 * absent param, so it can clear a preset's kind (Maintenance) as well.
 */
export const ALL_KINDS = "all";

/** The preset's filter with any valid `kind`, `state`, `system` search params on top. */
export function listFilter(
  preset: ListPreset,
  params: URLSearchParams,
): ListIncidentsInput {
  const { kind: presetKind, ...base } = PRESETS[preset].filter;
  const kindParam = params.get("kind");
  const parsedKind = IncidentKindSchema.safeParse(kindParam);
  const kind =
    kindParam === ALL_KINDS
      ? undefined
      : parsedKind.success
        ? parsedKind.data
        : presetKind;
  const state = StateParamSchema.safeParse(params.get("state"));
  const system = IncidentSystemSchema.safeParse(params.get("system"));
  return {
    ...base,
    limit: 200,
    ...(kind === undefined ? {} : { kind }),
    ...(state.success ? { state: state.data } : {}),
    ...(system.success ? { system: system.data } : {}),
  };
}

export function listFigures(
  incidents: readonly IncidentSummary[],
  nowMs: number,
): Figure[] {
  const open = incidents.filter((incident) => isOpenStatus(incident.status));
  const sev1 = open.filter((incident) => incident.severity === "sev1").length;
  // Takeover is for broken shared systems: unowned maintenance is not news.
  // The command view also counts a lapsed dispatch lease as unowned.
  const unowned = open.filter((incident) => {
    if (incident.kind !== "incident") return false;
    const { state } = describeCommand(incident.command, nowMs, incident.kind);
    return state === "eligible" || state === "waiting";
  }).length;
  const firing = open.reduce(
    (sum, incident) => sum + incident.firingSignals,
    0,
  );
  return [
    {
      label: "Open",
      value: open.length,
      ...(open.length > 0 ? { severity: "warning" as const } : {}),
    },
    {
      label: "SEV1 open",
      value: sev1,
      ...(sev1 > 0 ? { severity: "error" as const } : {}),
    },
    {
      label: "Unowned",
      value: unowned,
      hint: "Incidents with no commander or dispatch lease",
      ...(unowned > 0 ? { severity: "warning" as const } : {}),
    },
    { label: "Firing signals", value: firing },
  ];
}

const VIEW_LINKS: readonly {
  readonly preset: ListPreset;
  readonly label: string;
  readonly to: string;
}[] = [
  { preset: "open", label: "Open", to: INCIDENTS_BASE_PATH },
  {
    preset: "maintenance",
    label: "Maintenance",
    to: `${INCIDENTS_BASE_PATH}/maintenance`,
  },
  { preset: "history", label: "History", to: `${INCIDENTS_BASE_PATH}/history` },
];

/** The three list views as route tabs: each is its own URL and history entry. */
export function ViewTabs({
  current,
}: {
  readonly current: ListPreset;
}): React.JSX.Element {
  return (
    <NavTabs
      label="Incident views"
      items={VIEW_LINKS.map((view) => ({
        href: view.to,
        label: view.label,
        current: view.preset === current,
      }))}
      renderLink={({ href, ...props }) => <Link to={href} {...props} />}
    />
  );
}

export function IncidentTable({
  incidents,
  nowMs,
  caption,
}: {
  readonly incidents: readonly IncidentSummary[];
  readonly nowMs: number;
  /** The table's accessible name. */
  readonly caption: string;
}): React.JSX.Element {
  if (incidents.length === 0)
    return <State kind="empty">No incidents match these filters.</State>;
  return (
    <IncidentTableFrame
      caption={caption}
      trailingHead={
        <>
          <th scope="col" className="ui-num">
            Firing
          </th>
          <th scope="col" className="ui-num">
            Affected
          </th>
          <th scope="col" className="ui-num">
            Age
          </th>
        </>
      }
    >
      <tbody>
        {incidents.map((incident) => (
          <tr key={incident.id} data-open={isOpenStatus(incident.status)}>
            <th scope="row" data-wrap>
              <Link className="ui-row-link" to={incidentPath(incident.number)}>
                <span className="ui-mono ui-muted">{incident.identifier}</span>{" "}
                <span
                  className={
                    isOpenStatus(incident.status) ? undefined : "ui-muted"
                  }
                >
                  {incident.title}
                </span>
              </Link>
              {incident.kind === "maintenance" ? (
                <>
                  {" "}
                  <Chip>{KIND_LABEL.maintenance}</Chip>
                </>
              ) : null}
            </th>
            <IncidentStateCells incident={incident} nowMs={nowMs} />
            <td data-label="Firing signals" className="ui-num">
              {incident.firingSignals}
            </td>
            <td data-label="Affected" className="ui-num">
              {incident.affectedCount}
            </td>
            <td data-label="Age" className="ui-num">
              <time dateTime={incident.declaredAt}>
                {formatAge(incident.declaredAt, nowMs)}
              </time>
            </td>
          </tr>
        ))}
      </tbody>
    </IncidentTableFrame>
  );
}

type FilterKey = "kind" | "state" | "system";

function ListFilters({
  filter,
  onChange,
  onReset,
  end,
}: {
  readonly filter: ListIncidentsInput;
  readonly onChange: (key: FilterKey, value: string) => void;
  readonly onReset: (() => void) | null;
  readonly end: React.ReactNode;
}): React.JSX.Element {
  return (
    <FilterBar
      active={onReset !== null}
      {...(onReset === null ? {} : { onClear: onReset })}
      end={end}
      filters={
        <>
          <Field label="State" layout="inline">
            {(control) => (
              <select
                {...control}
                value={filter.state ?? "open"}
                onChange={(event) => {
                  onChange("state", event.target.value);
                }}
              >
                <option value="open">Open</option>
                <option value="resolved">Resolved</option>
                <option value="all">All</option>
              </select>
            )}
          </Field>
          <Field label="Kind" layout="inline">
            {(control) => (
              <select
                {...control}
                value={filter.kind ?? ALL_KINDS}
                onChange={(event) => {
                  onChange("kind", event.target.value);
                }}
              >
                <option value={ALL_KINDS}>All kinds</option>
                <option value="incident">Incidents</option>
                <option value="maintenance">Maintenance</option>
              </select>
            )}
          </Field>
          <Field label="System" layout="inline">
            {(control) => (
              <select
                {...control}
                value={filter.system ?? ""}
                onChange={(event) => {
                  onChange("system", event.target.value);
                }}
              >
                <option value="">All systems</option>
                {INCIDENT_SYSTEMS.map((system) => (
                  <option key={system} value={system}>
                    {systemLabel(system)}
                  </option>
                ))}
              </select>
            )}
          </Field>
        </>
      }
    />
  );
}

function ListPage({ preset }: { readonly preset: ListPreset }) {
  const [params, setParams] = useSearchParams();
  const filter = useMemo(() => listFilter(preset, params), [preset, params]);
  const listQuery = useQuery(incidentListQuery(filter));
  const incidents = Loaded.map(
    Loaded.fromQueryOutcome(listQuery),
    sortIncidents,
  );
  const viewerQueryResult = useQuery(viewerQuery());
  const viewer = Loaded.fromQueryOutcome(viewerQueryResult);
  const nowMs = useNow();
  const { title } = PRESETS[preset];
  const hasOverrides = ["kind", "state", "system"].some((key) =>
    params.has(key),
  );

  const change = (key: FilterKey, value: string) => {
    const next = new URLSearchParams(params);
    if (value === "") next.delete(key);
    else next.set(key, value);
    setParams(next, { replace: true });
  };

  const items = Loaded.getOrElse(incidents, null);
  const viewerValue = Loaded.getOrElse(viewer, undefined);
  const stream = useIncidentStream(null, items !== null);

  return (
    <main>
      <title>{`${title} · Hub`}</title>
      <IncidentsHeading
        title="Incidents"
        tabs={<ViewTabs current={preset} />}
        meta={items === null ? undefined : <LiveStatus snapshot={stream} />}
      >
        {viewerValue !== undefined && (
          <ButtonLink
            variant="primary"
            render={<Link to={`${INCIDENTS_BASE_PATH}/new`} />}
          >
            <PlusIcon aria-hidden="true" />
            Declare incident
          </ButtonLink>
        )}
      </IncidentsHeading>
      {viewer.status === "error" && items !== null && (
        <IncidentLoadError
          message={`Could not verify incident actions. ${Loaded.messageOf(viewer.errors[0].error)}`}
          fetching={viewer.fetching}
          retry={() => {
            void viewerQueryResult.refetch();
          }}
        />
      )}
      {items !== null && <FigureStrip figures={listFigures(items, nowMs)} />}
      <Section title={title} count={items === null ? undefined : items.length}>
        <ListFilters
          filter={filter}
          onChange={change}
          onReset={
            hasOverrides
              ? () => {
                  setParams(new URLSearchParams(), { replace: true });
                }
              : null
          }
          end={
            viewerValue === undefined ? undefined : (
              <ActingAs viewer={viewerValue} actor={actingActor(viewerValue)} />
            )
          }
        />
        <LoadingBlock
          values={{ incidents }}
          fallback={<State kind="loading">Loading incidents…</State>}
          renderError={(errors) => (
            <IncidentLoadError
              message={`Incidents are unavailable: ${Loaded.messageOf(errors[0].error)}`}
              fetching={incidents.fetching}
              retry={() => {
                void listQuery.refetch();
              }}
            />
          )}
        >
          {({ incidents: rows }, meta) => (
            <>
              <IncidentRefreshWarning
                errors={
                  meta.errors.length === 0 && viewer.status === "degraded"
                    ? viewer.errors
                    : meta.errors
                }
              />
              <IncidentTable incidents={rows} nowMs={nowMs} caption={title} />
            </>
          )}
        </LoadingBlock>
      </Section>
    </main>
  );
}

export function OpenIncidentsPage(): React.JSX.Element {
  return <ListPage preset="open" />;
}

export function MaintenancePage(): React.JSX.Element {
  return <ListPage preset="maintenance" />;
}

export function IncidentHistoryPage(): React.JSX.Element {
  return <ListPage preset="history" />;
}
