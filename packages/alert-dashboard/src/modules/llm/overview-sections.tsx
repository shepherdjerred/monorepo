import {
  Banner,
  Button,
  Chip,
  FigureStrip,
  Meter,
  Section,
  State,
  Switch,
  useNow,
} from "@shepherdjerred/console-ui";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ArrowDownIcon, ArrowUpIcon } from "lucide-react";

import { useState } from "react";

import { StaleNotice } from "#client/stale-notice.tsx";

import {
  llmAliasesQuery,
  llmKeysQuery,
  llmKillSwitchesQuery,
  llmPrioritiesQuery,
  llmQuotasQuery,
  llmSpendQuery,
  llmTracesQuery,
  useSetPriority,
  useToggleVirtualKey,
  useUpsertKillSwitch,
} from "./api.ts";
import {
  buildPriorityMap,
  formatInt,
  formatPercent,
  formatResetCountdown,
  formatUsd,
  harnessTitle,
  providerTitle,
  sortQuotasByPriority,
  summarizeSpendMetrics,
} from "./presentation.ts";
import {
  SetPriorityRequestSchema,
  type ProviderPriority,
  type QuotaSnapshot,
} from "./schema.ts";

function parsePriorityProvider(value: string | undefined) {
  if (value === undefined) return null;
  const parsed = SetPriorityRequestSchema.shape.provider.safeParse(value);
  return parsed.success ? parsed.data : null;
}

function canSwapProviders(
  left: string | undefined,
  right: string | undefined,
): boolean {
  return (
    left !== right &&
    parsePriorityProvider(left) !== null &&
    parsePriorityProvider(right) !== null
  );
}

export function QuotaStripSection(): React.JSX.Element {
  const nowMs = useNow();
  const quotasQuery = useQuery(llmQuotasQuery());
  const prioritiesQuery = useQuery(llmPrioritiesQuery());
  const setPriority = useSetPriority();
  const [priorityError, setPriorityError] = useState<string | null>(null);

  const quotasLoaded = Loaded.fromQuery(quotasQuery, ["quotas"]);
  const prioritiesLoaded = Loaded.fromQuery(prioritiesQuery, ["priorities"]);

  async function swapPriority(
    sorted: readonly QuotaSnapshot[],
    priorities: readonly ProviderPriority[],
    index: number,
    direction: -1 | 1,
  ): Promise<void> {
    const current = sorted[index];
    const adjacent = sorted[index + direction];
    if (current === undefined || adjacent === undefined) return;
    if (current.provider === adjacent.provider) return;

    const currentProvider = parsePriorityProvider(current.provider);
    const adjacentProvider = parsePriorityProvider(adjacent.provider);
    if (currentProvider === null || adjacentProvider === null) return;

    const rankMap = buildPriorityMap(priorities);
    const currentPriority = rankMap.get(current.provider) ?? index + 1;
    const adjacentPriority =
      rankMap.get(adjacent.provider) ?? index + direction + 1;

    setPriorityError(null);
    try {
      await setPriority.mutateAsync({
        provider: currentProvider,
        priority: adjacentPriority,
      });
      try {
        await setPriority.mutateAsync({
          provider: adjacentProvider,
          priority: currentPriority,
        });
      } catch (error) {
        try {
          await setPriority.mutateAsync({
            provider: currentProvider,
            priority: currentPriority,
          });
        } catch {
          // Preserve the original failure if rollback also rejects.
        }
        throw error;
      }
    } catch (error: unknown) {
      setPriorityError(
        error instanceof Error ? error.message : "Failed to update priority.",
      );
    }
  }

  return (
    <Section
      title="Subscription Quotas & Herdr Priority"
      actions={
        <span className="llm-muted">Ordered by Herdr priority (#1–#5)</span>
      }
    >
      <LoadingBlock
        values={{ quotas: quotasLoaded, priorities: prioritiesLoaded }}
        fallback={<State kind="loading">Loading subscription quotas…</State>}
        renderError={(errors) => (
          <State
            kind="error"
            action={
              <Button
                onClick={() => {
                  void quotasQuery.refetch();
                  void prioritiesQuery.refetch();
                }}
              >
                Retry
              </Button>
            }
          >
            {`Unable to load quotas: ${Loaded.messageOf(errors[0].error)}`}
          </State>
        )}
      >
        {({ quotas, priorities }, meta) => {
          const sorted = sortQuotasByPriority(quotas, priorities);
          const rankMap = buildPriorityMap(priorities);
          const displayedError =
            priorityError ?? setPriority.error?.message ?? null;
          return (
            <>
              <StaleNotice errors={meta.errors} label="Subscription quotas" />
              {displayedError === null ? null : (
                <Banner severity="error" role="alert">
                  {displayedError}
                </Banner>
              )}
              {sorted.length === 0 ? (
                <State kind="empty">
                  No subscription quota snapshots reported yet.
                </State>
              ) : (
                <div className="llm-quota-grid">
                  {sorted.map((snapshot, index) => {
                    const rank = rankMap.get(snapshot.provider) ?? index + 1;
                    const label = harnessTitle(
                      snapshot.source_cli,
                      snapshot.provider,
                    );
                    return (
                      <article
                        key={`${snapshot.provider}-${snapshot.account_key}`}
                        className="llm-quota-tile"
                        aria-label={`${label} quota card`}
                      >
                        <header className="llm-quota-head">
                          <div className="llm-quota-title-row">
                            <span className="llm-quota-rank">
                              {`#${String(rank)}`}
                            </span>
                            <h3 className="llm-quota-name">{label}</h3>
                          </div>
                          <div className="llm-quota-actions">
                            {([-1, 1] as const).map((dir) => {
                              const word = dir === -1 ? "up" : "down";
                              const Icon =
                                dir === -1 ? ArrowUpIcon : ArrowDownIcon;
                              const canMove = canSwapProviders(
                                snapshot.provider,
                                sorted[index + dir]?.provider,
                              );
                              return (
                                <Button
                                  key={word}
                                  disabled={!canMove || setPriority.isPending}
                                  aria-label={`Move ${label} ${word} in Herdr priority`}
                                  onClick={() => {
                                    void swapPriority(
                                      sorted,
                                      priorities,
                                      index,
                                      dir,
                                    );
                                  }}
                                >
                                  <Icon aria-hidden="true" />
                                </Button>
                              );
                            })}
                          </div>
                        </header>
                        <div className="llm-quota-meta">
                          <span>{providerTitle(snapshot.provider)}</span>
                          <span>{snapshot.host}</span>
                          {snapshot.plan_tier !== null && (
                            <Chip>{snapshot.plan_tier}</Chip>
                          )}
                          {snapshot.credits_balance !== null && (
                            <Chip severity="info">
                              {snapshot.credits_balance}
                            </Chip>
                          )}
                        </div>
                        <div className="llm-quota-windows">
                          {snapshot.windows.map((window) => (
                            <div
                              key={window.window_id}
                              className="llm-quota-window"
                            >
                              <Meter
                                block
                                label={window.window_label}
                                value={window.used_percent ?? 0}
                                max={100}
                                text={formatPercent(window.used_percent)}
                                detail={`Resets ${formatResetCountdown(window.resets_at, nowMs)}`}
                              />
                            </div>
                          ))}
                        </div>
                      </article>
                    );
                  })}
                </div>
              )}
            </>
          );
        }}
      </LoadingBlock>
    </Section>
  );
}

export function TelemetryAndPolicyRow(): React.JSX.Element {
  const spendQuery = useQuery(llmSpendQuery());
  const tracesQuery = useQuery(llmTracesQuery({ limit: 50 }));
  const keysQuery = useQuery(llmKeysQuery());
  const killSwitchesQuery = useQuery(llmKillSwitchesQuery());
  const aliasesQuery = useQuery(llmAliasesQuery());

  const toggleKey = useToggleVirtualKey();
  const upsertKillSwitch = useUpsertKillSwitch();

  const spendLoaded = Loaded.fromQuery(spendQuery, ["spend"]);
  const tracesLoaded = Loaded.fromQuery(tracesQuery, ["traces"]);
  const keysLoaded = Loaded.fromQuery(keysQuery, ["keys"]);
  const switchesLoaded = Loaded.fromQuery(killSwitchesQuery, ["kill-switches"]);
  const aliasesLoaded = Loaded.fromQuery(aliasesQuery, ["aliases"]);

  return (
    <div className="ui-columns">
      <Section
        title="Telemetry Overview"
        actions={
          <Link className="ui-chip" data-kind="tag" to="/llm/spend">
            Spend &amp; Billing
          </Link>
        }
      >
        <LoadingBlock
          values={{
            spend: spendLoaded,
            traces: tracesLoaded,
            keys: keysLoaded,
            switches: switchesLoaded,
          }}
          fallback={<State kind="loading">Loading telemetry…</State>}
          renderError={(errors) => (
            <State kind="error">
              {`Unable to load telemetry: ${Loaded.messageOf(errors[0].error)}`}
            </State>
          )}
        >
          {({ spend, traces, keys, switches }, meta) => {
            const metrics = summarizeSpendMetrics(spend, traces);
            const activeKeysCount = keys.filter(
              (entry) => entry.enabled,
            ).length;
            const activeSwitches = switches.filter((entry) => entry.active);
            return (
              <>
                <StaleNotice errors={meta.errors} label="Telemetry" />
                <FigureStrip
                  layout="wrap"
                  label="Gateway telemetry metrics"
                  figures={[
                    {
                      label: "API Cash Spend",
                      value: formatUsd(metrics.apiCashUsd),
                      hint: `${formatInt(metrics.totalRequests)} total requests`,
                      href: "/llm/spend",
                    },
                    {
                      label: "Sub Equiv Value",
                      value: formatUsd(metrics.subEquivUsd),
                      hint: `${formatInt(metrics.activeWorkloads)} active workloads`,
                      severity: "info",
                    },
                    {
                      label: "Active Virtual Keys",
                      value: `${String(activeKeysCount)} / ${String(keys.length)}`,
                      hint: "Gateway key policies",
                      href: "/llm/policies",
                    },
                    {
                      label: "Kill-Switches",
                      value: String(activeSwitches.length),
                      hint:
                        activeSwitches.length === 0
                          ? "All routes open"
                          : "Active route blocks",
                      severity: activeSwitches.length > 0 ? "warning" : "ok",
                      href: "/llm/policies",
                    },
                  ]}
                />
              </>
            );
          }}
        </LoadingBlock>
      </Section>

      <Section
        title="Quick Kill-Switch & Virtual Key Matrix"
        actions={
          <Link className="ui-chip" data-kind="tag" to="/llm/policies">
            Manage policies
          </Link>
        }
      >
        <LoadingBlock
          values={{
            keys: keysLoaded,
            switches: switchesLoaded,
            aliases: aliasesLoaded,
          }}
          fallback={<State kind="loading">Loading policy matrix…</State>}
          renderError={(errors) => (
            <State kind="error">
              {`Unable to load policies: ${Loaded.messageOf(errors[0].error)}`}
            </State>
          )}
        >
          {({ keys, switches, aliases }, meta) => {
            const globalSwitch = switches.find(
              (entry) => entry.scope === "global" && entry.target === "all",
            );
            const globalActive = globalSwitch?.active ?? false;
            const scopedSwitches = switches.filter(
              (entry) => !(entry.scope === "global" && entry.target === "all"),
            );
            const mutationError =
              toggleKey.error ?? upsertKillSwitch.error ?? null;

            return (
              <div className="llm-quick-grid">
                <StaleNotice errors={meta.errors} label="Quick policies" />
                {mutationError === null ? null : (
                  <Banner severity="error" role="alert">
                    {mutationError.message}
                  </Banner>
                )}

                <ul className="llm-quick-list" aria-label="Kill-switch toggles">
                  <li className="llm-quick-row">
                    <div className="llm-quick-row-info">
                      <span className="llm-quick-row-title">
                        Global Gateway Kill-Switch
                      </span>
                      <span className="llm-muted">
                        {globalActive
                          ? "All proxy traffic blocked"
                          : "Normal gateway routing"}
                      </span>
                    </div>
                    <Switch
                      label={globalActive ? "Active" : "Inactive"}
                      checked={globalActive}
                      disabled={upsertKillSwitch.isPending}
                      onCheckedChange={(checked) => {
                        upsertKillSwitch.mutate({
                          scope: "global",
                          target: "all",
                          reason: checked
                            ? "Activated from Overview quick matrix"
                            : "Cleared from Overview quick matrix",
                          active: checked,
                        });
                      }}
                    />
                  </li>
                  {scopedSwitches.slice(0, 3).map((item) => (
                    <li key={item.id} className="llm-quick-row">
                      <div className="llm-quick-row-info">
                        <span className="llm-quick-row-title">{`${item.scope}: ${item.target}`}</span>
                        <span className="llm-muted">
                          {item.reason || "Scoped circuit breaker"}
                        </span>
                      </div>
                      <Switch
                        label={item.active ? "Active" : "Inactive"}
                        checked={item.active}
                        disabled={upsertKillSwitch.isPending}
                        onCheckedChange={(checked) => {
                          upsertKillSwitch.mutate({
                            scope: item.scope,
                            target: item.target,
                            reason: item.reason,
                            active: checked,
                          });
                        }}
                      />
                    </li>
                  ))}
                </ul>

                <ul className="llm-quick-list" aria-label="Virtual key toggles">
                  {keys.slice(0, 4).map((keyRecord) => (
                    <li key={keyRecord.id} className="llm-quick-row">
                      <div className="llm-quick-row-info">
                        <span className="llm-quick-row-title">
                          {keyRecord.name}
                        </span>
                        <span className="llm-muted">{`${keyRecord.workload} · ${keyRecord.key_prefix}`}</span>
                      </div>
                      <Switch
                        label={keyRecord.enabled ? "Enabled" : "Disabled"}
                        checked={keyRecord.enabled}
                        disabled={toggleKey.isPending}
                        onCheckedChange={(checked) => {
                          toggleKey.mutate({
                            id: keyRecord.id,
                            body: { enabled: checked },
                          });
                        }}
                      />
                    </li>
                  ))}
                </ul>

                <div className="llm-alias-strip">
                  <p className="llm-alias-heading">Model Aliases</p>
                  {aliases.length === 0 ? (
                    <span className="llm-muted">No aliases configured.</span>
                  ) : (
                    <div className="ui-chips">
                      {aliases.map((alias) => (
                        <Chip
                          key={alias.alias}
                          label={alias.alias}
                          value={`${alias.target_provider}/${alias.target_model}`}
                          severity={alias.enabled ? "info" : "unknown"}
                        />
                      ))}
                    </div>
                  )}
                </div>
              </div>
            );
          }}
        </LoadingBlock>
      </Section>
    </div>
  );
}
