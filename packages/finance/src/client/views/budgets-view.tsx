import { fmtUSD } from "@shepherdjerred/finance/client/format.ts";
import {
  useWorkbench,
  type InspectorTarget,
} from "@shepherdjerred/finance/client/state/workbench.tsx";
import { useTRPC } from "@shepherdjerred/finance/client/trpc.ts";
import type {
  BudgetBucket,
  BudgetCategory,
} from "@shepherdjerred/finance/server/types.ts";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import type { ReactNode } from "react";

const BUCKETS: readonly {
  readonly key: BudgetBucket;
  readonly title: string;
  readonly sub: string;
}[] = [
  {
    key: "Fixed",
    title: "Fixed Expenses",
    sub: "Rent, USAA, Utilities, Audi Interest",
  },
  {
    key: "Non-Monthly",
    title: "Non-Monthly Rollover",
    sub: "Auto Maint, Travel, Gifts (+$1,150 roll)",
  },
  {
    key: "Flexible",
    title: "Flexible Discretionary",
    sub: "Groceries, Dining, Shopping, Subs",
  },
];

function BudgetHeaderBar({
  totalSpent,
  totalBudget,
  dayOfMonth,
  daysInMonth,
  pacePct,
  mode,
  onSelectMode,
}: {
  readonly totalSpent: number;
  readonly totalBudget: number;
  readonly dayOfMonth: number;
  readonly daysInMonth: number;
  readonly pacePct: number;
  readonly mode: "flex" | "category";
  readonly onSelectMode: (next: "flex" | "category") => void;
}): ReactNode {
  const rem = totalBudget - totalSpent;
  return (
    <div className="sheet" style={{ flexShrink: 0 }}>
      <div className="sheet-bar">
        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
          <h1 className="sheet-title">December 2026 Budget</h1>
          <span className={`st-pill ${rem >= 0 ? "auto" : "hike"}`}>
            {fmtUSD(totalSpent)} / {fmtUSD(totalBudget)} ·{" "}
            {rem >= 0 ? `${fmtUSD(rem)} left` : `${fmtUSD(Math.abs(rem))} over`}
          </span>
          <span className="mono subtle" style={{ fontSize: 11 }}>
            Day {dayOfMonth} of {daysInMonth} ({pacePct}% pace)
          </span>
        </div>
        <div className="seg-group" role="group" aria-label="Budget view mode">
          <button
            type="button"
            className="seg-btn"
            aria-pressed={mode === "flex"}
            onClick={() => {
              onSelectMode("flex");
            }}
          >
            Flex Budget
          </button>
          <button
            type="button"
            className="seg-btn"
            aria-pressed={mode === "category"}
            onClick={() => {
              onSelectMode("category");
            }}
          >
            By Category
          </button>
        </div>
      </div>
    </div>
  );
}

function FlexBucketGrid({
  categories,
  dayOfMonth,
  daysInMonth,
  pacePct,
}: {
  readonly categories: readonly BudgetCategory[];
  readonly dayOfMonth: number;
  readonly daysInMonth: number;
  readonly pacePct: number;
}): ReactNode {
  return (
    <div className="flex-grid">
      {BUCKETS.map((bk) => {
        const items = categories.filter((b) => b.bucket === bk.key);
        const sp = items.reduce((s, x) => s + x.spent, 0);
        const bg = items.reduce((s, x) => s + x.budget, 0);
        const pct = Math.min(100, Math.round((sp / Math.max(1, bg)) * 100));
        const fillCls = sp > bg ? "over" : pct > 95 ? "warn" : "";
        return (
          <div key={bk.key} className="flex-card">
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "baseline",
              }}
            >
              <span className="eyebrow">{bk.title}</span>
              <span
                className={`mono ${sp > bg ? "neg" : "pos"}`}
                style={{ fontSize: 11, fontWeight: 600 }}
              >
                {bg - sp >= 0
                  ? `${fmtUSD(bg - sp)} left`
                  : `${fmtUSD(sp - bg)} over`}
              </span>
            </div>
            <div style={{ display: "flex", alignItems: "baseline", gap: 6 }}>
              <span className="serif" style={{ fontSize: 22, fontWeight: 500 }}>
                {fmtUSD(sp)}
              </span>
              <span className="mono muted" style={{ fontSize: 12 }}>
                / {fmtUSD(bg)}
              </span>
            </div>
            <div
              className="pace-track"
              title={`Day ${String(dayOfMonth)} of ${String(daysInMonth)} pace marker at ${String(pacePct)}%`}
            >
              <div
                className={`pace-fill ${fillCls}`}
                style={{ width: `${String(pct)}%` }}
              />
              <div
                className="pace-marker"
                style={{ left: `${String(pacePct)}%` }}
              />
            </div>
            <div className="muted" style={{ fontSize: 11 }}>
              {bk.sub}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function BudgetCategoryTable({
  categories,
  isCatEdit,
  pacePct,
  inspector,
  onSelectCategory,
  onUpdateTarget,
}: {
  readonly categories: readonly BudgetCategory[];
  readonly isCatEdit: boolean;
  readonly pacePct: number;
  readonly inspector: InspectorTarget;
  readonly onSelectCategory: (id: string) => void;
  readonly onUpdateTarget: (id: string, budget: number) => void;
}): ReactNode {
  return (
    <div className="sheet table-sheet">
      <div className="sheet-bar" style={{ minHeight: 36 }}>
        <span className="eyebrow">
          {isCatEdit
            ? "By Category · Edit Monthly Targets Inline (Live Recalculation)"
            : "Flex Bucket Breakdown · Click any category to inspect details"}
        </span>
        <span className="mono subtle" style={{ fontSize: 10.5 }}>
          {isCatEdit
            ? "Changes persist via tRPC & update KPI bar immediately"
            : "Switch to By Category to edit targets inline"}
        </span>
      </div>
      <div
        className="table-scroll scroller"
        tabIndex={0}
        role="region"
        aria-label="Budget categories table"
      >
        <table className="wb-table is-compact">
          <thead>
            <tr>
              <th scope="col">Category</th>
              <th scope="col">Bucket</th>
              <th scope="col" className="num">
                Rollover
              </th>
              <th scope="col" className="num">
                Budget
              </th>
              <th scope="col" className="num">
                Spent
              </th>
              <th scope="col" className="num">
                Remaining
              </th>
              <th scope="col" style={{ width: 110 }}>
                Pace
              </th>
            </tr>
          </thead>
          <tbody>
            {categories.map((b) => {
              const isSel =
                inspector.type === "budget" && inspector.id === b.id;
              const left = b.budget + b.rollover - b.spent;
              const pct = Math.min(
                100,
                Math.round((b.spent / Math.max(1, b.budget)) * 100),
              );
              const fillCls =
                b.spent > b.budget ? "over" : pct > 95 ? "warn" : "";
              return (
                <tr
                  key={b.id}
                  className={isSel ? "is-selected" : undefined}
                  onClick={() => {
                    onSelectCategory(b.id);
                  }}
                >
                  <td style={{ fontWeight: 500 }}>{b.name}</td>
                  <td>
                    <span className="src-badge">{b.bucket}</span>
                  </td>
                  <td className={`num ${b.rollover > 0 ? "pos" : "subtle"}`}>
                    {b.rollover > 0 ? `+${fmtUSD(b.rollover)}` : "—"}
                  </td>
                  <td
                    className="num"
                    onClick={(e) => {
                      if (isCatEdit) e.stopPropagation();
                    }}
                  >
                    {isCatEdit ? (
                      <input
                        type="number"
                        step={10}
                        min={0}
                        className="budget-input"
                        defaultValue={b.budget}
                        key={`${b.id}-${String(b.budget)}`}
                        aria-label={`Monthly budget target for ${b.name}`}
                        onBlur={(e) => {
                          const nextVal = Math.max(
                            0,
                            Number(e.target.value) || 0,
                          );
                          if (nextVal !== b.budget) {
                            onUpdateTarget(b.id, nextVal);
                          }
                        }}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.currentTarget.blur();
                          }
                        }}
                      />
                    ) : (
                      fmtUSD(b.budget)
                    )}
                  </td>
                  <td className="num">{fmtUSD(b.spent)}</td>
                  <td
                    className={`num ${left < 0 ? "neg" : "pos"}`}
                    style={{ fontWeight: 600 }}
                  >
                    {fmtUSD(left, true)}
                  </td>
                  <td>
                    <div className="pace-track" style={{ height: 7 }}>
                      <div
                        className={`pace-fill ${fillCls}`}
                        style={{ width: `${String(pct)}%` }}
                      />
                      <div
                        className="pace-marker"
                        style={{
                          left: `${String(pacePct)}%`,
                          top: -2,
                          bottom: -2,
                        }}
                      />
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function BudgetsView({
  mode,
}: {
  readonly mode: "flex" | "category";
}): ReactNode {
  const { inspector, inspect } = useWorkbench();
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const navigate = useNavigate();

  const budgetsQuery = useQuery(trpc.budgets.get.queryOptions());

  const updateTargetMutation = useMutation(
    trpc.budgets.updateTarget.mutationOptions({
      onSuccess: () => {
        void Promise.all([
          queryClient.invalidateQueries({
            queryKey: trpc.budgets.get.queryKey(),
          }),
          queryClient.invalidateQueries({
            queryKey: trpc.overview.get.queryKey(),
          }),
        ]);
      },
    }),
  );

  return (
    <section className="view-panel" aria-label="Budgets">
      <LoadingBlock values={{ budgets: Loaded.fromQuery(budgetsQuery) }}>
        {({ budgets }) => {
          const pacePct = Math.round(
            (budgets.dayOfMonth / budgets.daysInMonth) * 100,
          );
          return (
            <>
              <BudgetHeaderBar
                totalSpent={budgets.totalSpent}
                totalBudget={budgets.totalBudget}
                dayOfMonth={budgets.dayOfMonth}
                daysInMonth={budgets.daysInMonth}
                pacePct={pacePct}
                mode={mode}
                onSelectMode={(next) => {
                  void navigate({ to: "/budgets", search: { mode: next } });
                }}
              />
              <FlexBucketGrid
                categories={budgets.categories}
                dayOfMonth={budgets.dayOfMonth}
                daysInMonth={budgets.daysInMonth}
                pacePct={pacePct}
              />
              <BudgetCategoryTable
                categories={budgets.categories}
                isCatEdit={mode === "category"}
                pacePct={pacePct}
                inspector={inspector}
                onSelectCategory={(id) => {
                  inspect({ type: "budget", id });
                }}
                onUpdateTarget={(id, budget) => {
                  updateTargetMutation.mutate({ id, budget });
                }}
              />
            </>
          );
        }}
      </LoadingBlock>
    </section>
  );
}
