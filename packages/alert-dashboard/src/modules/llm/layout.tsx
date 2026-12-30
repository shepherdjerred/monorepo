import {
  Banner,
  Button,
  Chip,
  isEditableTarget,
  NavTabs,
  StatusGlyph,
  useNow,
} from "@shepherdjerred/console-ui";
import { routerHrefLink, RouterLink } from "@shepherdjerred/console-client";
import { useQuery } from "@tanstack/react-query";
import { PanelLeftIcon, XIcon } from "lucide-react";
import { useCallback, useId, type ReactNode } from "react";

import { PageHeading } from "#client/ops/ops-ui.tsx";

import {
  llmKillSwitchesQuery,
  llmPrioritiesQuery,
  llmQuotasQuery,
} from "./api.ts";
import {
  computeRecommendedHarness,
  formatPercent,
  harnessTitle,
  hasGlobalKillSwitch,
  type RecommendedHarness,
} from "./presentation.ts";
import { FacetRail, filterLabel } from "./workbench/facet-rail.tsx";
import { GlobalKillSwitch } from "./workbench/kill-switch.tsx";
import { useRailOpen } from "./workbench/rail-state.ts";
import {
  FILTER_KEYS,
  applicableFilters,
  lensHref,
  NO_FILTERS,
  TRAFFIC_FILTERS,
  useWorkbench,
  type FilterKey,
} from "./workbench/search.ts";
import { RefreshButton } from "./workbench/refresh-button.tsx";
import { toggleValue } from "./workbench/value-list.ts";
import { RangePicker } from "./workbench/range-picker.tsx";
import "./llm.css";
import "./workbench/workbench.css";
import "./workbench/panels.css";
import "./traces/request.css";

const LENSES = [
  { path: "/llm", label: "Overview" },
  { path: "/llm/traces", label: "Traces" },
  { path: "/llm/spend", label: "Spend" },
  { path: "/llm/policies", label: "Keys & Routing" },
  { path: "/llm/models", label: "Models" },
  { path: "/llm/fleet", label: "Fleet" },
] as const;
type LlmLensPath = (typeof LENSES)[number]["path"];

function renderGatewayChip(options: {
  readonly isLoading: boolean;
  readonly isError: boolean;
  readonly hasKillSwitchData: boolean;
  readonly globalKilled: boolean;
}): React.JSX.Element {
  if (options.hasKillSwitchData && options.globalKilled) {
    return (
      <Chip severity="error">
        <StatusGlyph severity="error" label="Global kill-switch active" />
      </Chip>
    );
  }
  if (options.isError) {
    return (
      <Chip severity="error">
        <StatusGlyph severity="error" label="Gateway unavailable" />
      </Chip>
    );
  }
  if (options.isLoading) {
    return (
      <Chip severity="unknown">
        <StatusGlyph severity="unknown" label="Connecting…" />
      </Chip>
    );
  }
  return (
    <Chip severity="ok">
      <StatusGlyph severity="ok" label="Gateway live" />
    </Chip>
  );
}

function renderAutoPickChip(options: {
  readonly globalKilled: boolean;
  readonly hasKillSwitchData: boolean;
  readonly recommended: RecommendedHarness | null;
  readonly isLoading: boolean;
  readonly isError: boolean;
}): React.JSX.Element {
  if (options.hasKillSwitchData && options.globalKilled) {
    return <Chip severity="error">Herdr Auto-Pick: Halted</Chip>;
  }
  if (options.isError) {
    return <Chip severity="error">Herdr Auto-Pick: Unavailable</Chip>;
  }
  if (options.isLoading) {
    return <Chip>Herdr Auto-Pick: …</Chip>;
  }
  if (options.recommended !== null) {
    const rec = options.recommended;
    return (
      <Chip severity="ok">
        {`Herdr Auto-Pick: ${harnessTitle(rec.sourceCli, rec.provider)} · ${formatPercent(rec.usedPercent)} (#${String(rec.priority)})`}
      </Chip>
    );
  }
  return <Chip severity="warning">Herdr Auto-Pick: None eligible</Chip>;
}

function StatusChips(): React.JSX.Element {
  const nowMs = useNow();
  const quotasQuery = useQuery(llmQuotasQuery());
  const prioritiesQuery = useQuery(llmPrioritiesQuery());
  const killSwitchesQuery = useQuery(llmKillSwitchesQuery());
  const isError =
    quotasQuery.isError || prioritiesQuery.isError || killSwitchesQuery.isError;
  const { data: quotas } = quotasQuery;
  const { data: priorities } = prioritiesQuery;
  const { data: killSwitches } = killSwitchesQuery;
  const ready =
    quotas !== undefined &&
    priorities !== undefined &&
    killSwitches !== undefined;
  const state = {
    isLoading: !ready,
    isError,
    hasKillSwitchData: killSwitches !== undefined,
    globalKilled: hasGlobalKillSwitch(killSwitches ?? []),
  };
  return (
    <div className="llm-context-chips">
      {renderGatewayChip(state)}
      {renderAutoPickChip({
        ...state,
        recommended:
          ready && !isError
            ? computeRecommendedHarness(quotas, priorities, killSwitches, nowMs)
            : null,
      })}
    </div>
  );
}

/** The trail from every request to this slice; each step can be removed. */
function FilterTrail({
  supported,
}: {
  readonly supported: ReadonlySet<FilterKey>;
}): React.JSX.Element {
  const { search, update } = useWorkbench();
  const active = FILTER_KEYS.flatMap((key) =>
    (search[key] ?? []).map((value) => ({ key, value })),
  );
  const clearAll = (): void => {
    const patch: Record<string, undefined> = {};
    for (const key of FILTER_KEYS) {
      patch[key] = undefined;
    }
    update(patch);
  };
  return (
    <ul className="llm-trail" aria-label="Active filters">
      {active.length === 0 ? <li>All traffic</li> : null}
      {active.map(({ key, value }) => {
        const applied = supported.has(key);
        const label = filterLabel(key, value);
        return (
          <li key={`${key}:${value}`}>
            <button
              type="button"
              className="llm-pill"
              data-idle={applied ? undefined : ""}
              aria-label={`Remove filter ${label}${applied ? "" : ", which this view does not use"}`}
              onClick={() => {
                update({ [key]: toggleValue(search[key] ?? [], value) });
              }}
            >
              {label}
              {applied ? "" : " (not used here)"}
              <XIcon aria-hidden="true" />
            </button>
          </li>
        );
      })}
      {active.length > 1 ? (
        <li>
          <button
            type="button"
            className="llm-pill"
            data-idle=""
            onClick={clearAll}
          >
            Clear all
          </button>
        </li>
      ) : null}
    </ul>
  );
}

/**
 * The frame of every LLM Console page: lens tabs that keep the slice, the
 * active filters and range, the facet rail, the page, and an inspector beside
 * it while something is selected.
 */
export function LlmConsoleShell({
  title,
  lens,
  supported = NO_FILTERS,
  inspector = null,
  children,
}: {
  readonly title: string;
  readonly lens: LlmLensPath;
  /** The filters this lens applies; none by default. */
  readonly supported?: ReadonlySet<FilterKey>;
  readonly inspector?: ReactNode;
  readonly children: ReactNode;
}): React.JSX.Element {
  const railId = useId();
  const mainRef = useCallback((node: HTMLElement | null) => {
    if (node === null) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (
        event.key !== "/" ||
        event.defaultPrevented ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        isEditableTarget(event.target)
      ) {
        return;
      }
      const searchInput = node.querySelector<HTMLInputElement>(
        'input[type="search"]',
      );
      if (searchInput === null) return;
      event.preventDefault();
      searchInput.focus();
      searchInput.select();
    };
    node.ownerDocument.addEventListener("keydown", onKeyDown);
    return () => {
      node.ownerDocument.removeEventListener("keydown", onKeyDown);
    };
  }, []);
  const rail = useRailOpen();
  const { search } = useWorkbench();
  const slice = applicableFilters(search, TRAFFIC_FILTERS);
  const killSwitches = useQuery(llmKillSwitchesQuery());
  return (
    <main ref={mainRef} className="llm-page">
      <title>{`${title} · LLM Console · Hub`}</title>
      <PageHeading
        title={title}
        lead={
          <nav className="llm-breadcrumb" aria-label="Breadcrumb">
            <RouterLink href="/">Hub</RouterLink>
            <span aria-hidden="true">/</span>
            <RouterLink href="/llm">LLM</RouterLink>
            <span aria-hidden="true">/</span>
          </nav>
        }
        tabs={
          <NavTabs
            label="LLM Console views"
            items={LENSES.map(({ path, label }) => ({
              href: lensHref(path, slice),
              label,
              current: path === lens,
            }))}
            renderLink={routerHrefLink}
          />
        }
      >
        <GlobalKillSwitch />
      </PageHeading>
      {hasGlobalKillSwitch(killSwitches.data ?? []) ? (
        <Banner severity="error" role="alert">
          The global kill switch is on. The gateway refuses every API request.
          Subscription traffic is not stopped.
        </Banner>
      ) : null}
      <div className="llm-context">
        <Button
          aria-expanded={rail.open}
          aria-controls={rail.open ? railId : undefined}
          onClick={rail.toggle}
        >
          <PanelLeftIcon aria-hidden="true" />
          Filters
        </Button>
        <FilterTrail supported={supported} />
        <StatusChips />
        <RefreshButton />
        <RangePicker />
      </div>
      <div className="llm-workbench">
        <div
          className="llm-columns"
          data-rail={rail.open ? "" : undefined}
          data-inspector={inspector === null ? undefined : ""}
        >
          {rail.open ? <FacetRail id={railId} supported={supported} /> : null}
          <div className="llm-center">{children}</div>
          {inspector}
        </div>
      </div>
    </main>
  );
}
