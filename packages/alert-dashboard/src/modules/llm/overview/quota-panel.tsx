import {
  Banner,
  Button,
  Chip,
  CopyButton,
  RelativeTime,
  State,
  useNow,
} from "@shepherdjerred/console-ui";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useQuery } from "@tanstack/react-query";
import { ArrowDownIcon, ArrowUpIcon } from "lucide-react";

import { useState } from "react";

import { StaleNotice } from "#client/stale-notice.tsx";

import {
  llmPrioritiesQuery,
  llmQuotasQuery,
  useSetPriority,
} from "#modules/llm/api.ts";
import {
  buildPriorityMap,
  harnessTitle,
  providerTitle,
  sortQuotasByPriority,
} from "#modules/llm/presentation.ts";
import { QuotaWindows } from "#modules/llm/quota-window.tsx";
import {
  SetPriorityRequestSchema,
  type ProviderPriority,
  type QuotaSnapshot,
} from "#modules/llm/schema.ts";
import { Panel } from "#modules/llm/workbench/panel.tsx";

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

export function QuotaPanel(): React.JSX.Element {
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
    <Panel
      title="Subscription quotas"
      note="in Herdr's priority order"
      actions={
        <CopyButton
          text="toolkit llm quotas list --json"
          label="Copy quotas CLI"
          variant="text"
        />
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
                          <span>
                            {"Observed "}
                            <RelativeTime value={snapshot.captured_at} />
                          </span>
                          {snapshot.plan_tier !== null && (
                            <Chip>{snapshot.plan_tier}</Chip>
                          )}
                          {snapshot.credits_balance !== null && (
                            <Chip severity="info">
                              {snapshot.credits_balance}
                            </Chip>
                          )}
                        </div>
                        <QuotaWindows
                          windows={snapshot.windows}
                          nowMs={nowMs}
                        />
                      </article>
                    );
                  })}
                </div>
              )}
            </>
          );
        }}
      </LoadingBlock>
    </Panel>
  );
}
