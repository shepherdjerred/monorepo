import { Chip, NavTabs, StatusGlyph, useNow } from "@shepherdjerred/console-ui";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";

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
import "./llm.css";

export type LlmRoutePath =
  | "/llm"
  | "/llm/traces"
  | "/llm/policies"
  | "/llm/spend";

const LLM_TABS: readonly {
  readonly href: LlmRoutePath;
  readonly label: string;
}[] = [
  { href: "/llm", label: "Overview" },
  { href: "/llm/traces", label: "Traces & Trajectories" },
  { href: "/llm/policies", label: "Keys, Budgets & Aliases" },
  { href: "/llm/spend", label: "Spend & Billing" },
];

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

const CONSOLE_TITLE = "LLM Console";

export function LlmConsoleShell({
  title,
  currentPath,
  children,
}: {
  readonly title: string;
  readonly currentPath: LlmRoutePath;
  readonly children: ReactNode;
}): React.JSX.Element {
  const nowMs = useNow();
  const quotasQuery = useQuery(llmQuotasQuery());
  const prioritiesQuery = useQuery(llmPrioritiesQuery());
  const killSwitchesQuery = useQuery(llmKillSwitchesQuery());

  const quotas = quotasQuery.data ?? [];
  const priorities = prioritiesQuery.data ?? [];
  const killSwitches = killSwitchesQuery.data ?? [];
  const isShellError =
    quotasQuery.isError || prioritiesQuery.isError || killSwitchesQuery.isError;
  const isShellLoading =
    quotasQuery.isPending ||
    prioritiesQuery.isPending ||
    killSwitchesQuery.isPending ||
    quotasQuery.data === undefined ||
    prioritiesQuery.data === undefined ||
    killSwitchesQuery.data === undefined;

  const hasKillSwitchData = killSwitchesQuery.data !== undefined;
  const globalKilled = hasKillSwitchData && hasGlobalKillSwitch(killSwitches);
  const recommended =
    isShellLoading || isShellError
      ? null
      : computeRecommendedHarness(quotas, priorities, killSwitches, nowMs);

  return (
    <main className="llm-page">
      <title>
        {title === CONSOLE_TITLE
          ? `${CONSOLE_TITLE} · Hub`
          : `${title} · ${CONSOLE_TITLE} · Hub`}
      </title>
      <PageHeading title={title} meta="Gateway routing, quotas & telemetry">
        <div className="llm-header-pills">
          {renderGatewayChip({
            isLoading: isShellLoading,
            isError: isShellError,
            hasKillSwitchData,
            globalKilled,
          })}
          {renderAutoPickChip({
            globalKilled,
            hasKillSwitchData,
            recommended,
            isLoading: isShellLoading,
            isError: isShellError,
          })}
        </div>
      </PageHeading>
      <div className="llm-subnav">
        <NavTabs
          label="LLM Console views"
          items={LLM_TABS.map((tab) => ({
            href: tab.href,
            label: tab.label,
            current: tab.href === currentPath,
          }))}
          renderLink={(props) => (
            <Link
              to={props.href}
              className={props.className}
              activeOptions={{ exact: true, includeSearch: false }}
              activeProps={{}}
              {...(props["aria-current"] === undefined
                ? {}
                : { "aria-current": props["aria-current"] })}
            >
              {props.children}
            </Link>
          )}
        />
      </div>
      {children}
    </main>
  );
}
