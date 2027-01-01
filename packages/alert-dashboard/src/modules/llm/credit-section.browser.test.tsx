import "@shepherdjerred/console-ui/styles/index.css";
import "#styles/globals.css";
import "./llm.css";

import {
  assertResponsiveAndAccessible,
  mountBrowserNode,
} from "@shepherdjerred/console-ui/testing/browser.ts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { expect, it, vi } from "vitest";
import { page } from "vitest/browser";

import { llmFinanceKeys, runwayQuery, RunwaySchema } from "./finance/api.ts";
import { CreditRunway } from "./overview/credit-runway.tsx";
import { LlmApiError } from "./reports/api-error.ts";
import { BalanceSnapshots } from "./finance/balance-snapshots.tsx";
import { OpenAiComplimentaryUsage } from "./finance/credit-section.tsx";
import { sharedBudgetsQuery } from "./policies/api.ts";
import { SharedBudgets } from "./policies/shared-budgets.tsx";
import { SharedBudgetSchema } from "./schema.ts";

it("separates included balance from reserves and withholds uncertain incentive headroom", async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { staleTime: Infinity } },
  });
  const row = RunwaySchema.parse({
    provider: "openai",
    observed_at: "2026-12-02T11:00:00Z",
    expires_at: "2026-12-21T09:00:00Z",
    grant_usd: 80,
    included_usd: 45,
    purchased_usd: 25,
    estimated_remaining_usd: 40,
    daily_allowance_usd: 4,
    daily_spend_usd: 6,
    depletion_at: "2026-12-18T00:00:00Z",
    projected_purchased_usd: 20,
    purchased_used_usd: 0,
    stale: false,
    needs_observation: false,
    at_risk: true,
    complimentary: {
      flagship_tokens: 0,
      mini_tokens: 0,
      unclassified_tokens: 125,
      flagship_limit: 500,
      mini_limit: 2000,
      reported_at: "2026-12-11T09:00:00Z",
      savings_usd: null,
    },
  });
  const key = runwayQuery().queryKey;
  client.setQueryData(key, { kind: "data", value: [row] });
  const unmount = await mountBrowserNode(
    <QueryClientProvider client={client}>
      <main>
        <h1>Spending</h1>
        <CreditRunway />
      </main>
    </QueryClientProvider>,
  );
  try {
    const panel = page.getByRole("region", { name: "Credit runway" });
    const content = () => panel.element().textContent;
    expect(content()).toContain("$40.00 included left");
    expect(content()).toContain("Shortfall likely");
    expect(content()).toContain("$25.00");
    expect(content()).toContain("$20.00");
    expect(content()).toContain("Remaining unknown");
    expect(content()).toContain("Unknown estimated savings");
    await assertResponsiveAndAccessible();
    await act(async () => {
      client.setQueryData(key, {
        kind: "data",
        value: [{ ...row, stale: true, at_risk: false, complimentary: null }],
      });
    });
    await vi.waitFor(() => expect(content()).toContain("Billing data stale"));
    expect(content()).not.toContain("On track");
    expect(content()).toContain("Daily usage unavailable");
    await act(async () => {
      client.setQueryData(key, {
        kind: "unavailable",
        error: new LlmApiError(403, "Forbidden"),
      });
    });
    await vi.waitFor(() => expect(content()).toContain("Forbidden"));
    expect(content()).not.toContain("$40.00");
  } finally {
    await unmount();
    client.clear();
  }
});

it("distinguishes missing and zero observed OpenAI usage", async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { staleTime: Infinity } },
  });
  client.setQueryData(llmFinanceKeys.openAiComplimentary(), { tokens: null });
  const unmount = await mountBrowserNode(
    <QueryClientProvider client={client}>
      <main>
        <h1>Spend &amp; Credits</h1>
        <OpenAiComplimentaryUsage />
      </main>
    </QueryClientProvider>,
  );
  try {
    const usage = page.getByRole("paragraph").filter({
      hasText: "OpenAI complimentary tokens today (UTC)",
    });
    const usageText = () => usage.element().textContent;
    expect(usageText()).toContain("Unavailable");

    await act(async () => {
      client.setQueryData(llmFinanceKeys.openAiComplimentary(), { tokens: 0 });
    });
    await vi.waitFor(() => expect(usageText()).toContain("(UTC) 0 ·"));

    await act(async () => {
      client.setQueryData(llmFinanceKeys.openAiComplimentary(), {
        tokens: 10_999_374,
      });
    });
    await vi.waitFor(() => expect(usageText()).toContain("10,999,374"));
    await assertResponsiveAndAccessible();
  } finally {
    await unmount();
    client.clear();
  }
});

it("records a provider statement and renders its verified zero balance independently of estimates", async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { staleTime: Infinity } },
  });
  client.setQueryData(llmFinanceKeys.balanceSnapshots(), {
    kind: "data",
    value: [],
  });
  const route = "/api/llm/finance/balance-snapshots";
  const snapshot = {
    id: "1e6a3609-18d7-4b42-9b3c-2a1cc67c8265",
    provider: "openai",
    account_id: "org-fixture",
    balance_usd: 0,
    observed_at: "2026-12-28T10:00:00Z",
    source: "statement",
    expires_at: null,
    through_date: "2026-12-27",
    estimate_usd: null,
    difference_usd: null,
  };
  let recorded = false;
  let authorized = true;
  const fetch = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async (input, init) => {
      expect(input).toBe(route);
      if (!authorized)
        return Response.json({ error: "Forbidden" }, { status: 403 });
      if (init?.method !== "POST")
        return Response.json(recorded ? [snapshot] : []);
      const body = await new Response(init.body).json();
      expect(body).toEqual({
        provider: snapshot.provider,
        account_id: snapshot.account_id,
        balance_usd: snapshot.balance_usd,
        observed_at: snapshot.observed_at,
        source: snapshot.source,
        expires_at: null,
        through_date: snapshot.through_date,
      });
      recorded = true;
      return Response.json(snapshot, { status: 201 });
    });
  const unmount = await mountBrowserNode(
    <QueryClientProvider client={client}>
      <main>
        <h1>Spend &amp; Billing</h1>
        <BalanceSnapshots />
      </main>
    </QueryClientProvider>,
  );
  try {
    await expect
      .element(page.getByText("No verified provider balances recorded yet."))
      .toBeVisible();
    await act(async () => {
      await page
        .getByText("Record a verified balance", { exact: true })
        .click();
      await page.getByLabelText("Billing account ID").fill(snapshot.account_id);
      await page.getByLabelText("Balance (USD)").fill("0");
      await page.getByLabelText("Observed at (UTC)").fill("2026-12-28T10:00");
      await page
        .getByLabelText("Usage covered through (UTC)")
        .fill(snapshot.through_date);
      await page
        .getByLabelText("Source", { exact: true })
        .selectOptions("statement");
      await page.getByRole("button", { name: "Save balance" }).click();
    });
    const table = page.getByRole("table", {
      name: "Latest verified API balances",
    });
    await expect
      .element(table.getByRole("cell", { name: "$0.00" }))
      .toBeVisible();
    await expect.element(page.getByText("Balance recorded.")).toBeVisible();
    expect(table.element().textContent).toContain("Unavailable");
    await assertResponsiveAndAccessible();
    authorized = false;
    await act(async () => {
      await client.invalidateQueries({
        queryKey: llmFinanceKeys.balanceSnapshots(),
      });
    });
    await expect
      .element(page.getByText("Unable to load verified balances: Forbidden"))
      .toBeVisible();
    expect(table.query()).toBeNull();
  } finally {
    await unmount();
    client.clear();
    fetch.mockRestore();
  }
});

it("shows warnings without a hard cap and identifies provider-cycle enforcement", async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { staleTime: Infinity } },
  });
  const shared = SharedBudgetSchema.array().parse([
    {
      id: "6b94733e-9834-4911-b9fb-569ab158710e",
      provider: null,
      created_at: "2026-12-01T00:00:00Z",
      updated_at: "2026-12-01T00:00:00Z",
      period: "daily",
      soft_limit_usd: 35,
      hard_limit_usd: 70,
      enforcement: {
        warning_only: true,
        billing_cycle_day: null,
        billing_account_id: null,
      },
    },
    {
      id: "d6508907-494c-4336-86a2-47a964f7ccff",
      provider: "openai",
      created_at: "2026-12-01T00:00:00Z",
      updated_at: "2026-12-01T00:00:00Z",
      period: "monthly",
      soft_limit_usd: 170,
      hard_limit_usd: 400,
      enforcement: {
        warning_only: false,
        billing_cycle_day: 26,
        billing_account_id: "project-fixture",
      },
    },
  ]);
  client.setQueryData(sharedBudgetsQuery().queryKey, {
    kind: "data",
    value: shared,
  });
  const unmount = await mountBrowserNode(
    <QueryClientProvider client={client}>
      <main>
        <h1>LLM policies</h1>
        <SharedBudgets />
      </main>
    </QueryClientProvider>,
  );
  try {
    const panel = page.getByRole("region", { name: "Shared budgets" });
    await expect.element(panel.getByText(/Warnings only/u)).toBeVisible();
    await expect.element(panel.getByText(/\$400.00/u)).toBeVisible();
    await expect.element(panel.getByText(/resets on day 26/u)).toBeVisible();
    expect(panel.element().textContent).not.toContain("$70.00");
  } finally {
    await unmount();
    client.clear();
  }
});
