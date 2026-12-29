import { randomBytes } from "node:crypto";
import {
  type CreateReportInput,
  type FailureReport,
  type FailureReportDetail,
  type FailureReportSummary,
  type ListReportsInput,
  summarizeReport,
} from "#contract/report-schemas.ts";
import type { ScopeName } from "#contract/schemas.ts";
import {
  assertScopeCapability,
  type BrowserCapability,
  BrowserPolicyError,
} from "#security/policy.ts";
import { reportText, reportUrl } from "./report-redaction.ts";
import { captureReportScreenshot } from "./report-screenshot.ts";
import { ReportStore } from "./report-store.ts";
import { assertNotSecretLocked } from "./secret-state.ts";
import {
  BrowserNotFoundError,
  BrowserOperationError,
  type ManagedTab,
  type OwnedTab,
  pushBounded,
} from "./types.ts";

const MAX_STEPS = 30;
const MAX_LOG_ENTRIES = 30;
const REPEAT_WINDOW_MS = 60_000;

type StepOptions = {
  /** Text the step typed, which an error message could repeat. */
  readonly typed?: readonly (string | undefined)[];
  /** Leaves successes out of the timeline, for steps that run constantly. */
  readonly onlyFailures?: boolean;
};

function withoutTypedText(
  message: string,
  typed: readonly (string | undefined)[],
): string {
  return typed
    .filter((text) => text !== undefined && text.length > 2)
    .reduce<string>(
      (result, text) => result.replaceAll(text ?? "", "[typed text]"),
      message,
    );
}

/**
 * Answers a caller is expected to handle, such as "not allowed", or "try
 * again" the first time. The same step failing again in a row is a real failure.
 */
function isRoutine(error: unknown, failuresInARow: number): boolean {
  return (
    error instanceof BrowserPolicyError ||
    (error instanceof BrowserOperationError &&
      ((error.retryable && failuresInARow < 2) ||
        error.status === 400 ||
        error.code === "page_replaced"))
  );
}

/** Returns how many times in a row the step has now ended this way. */
function recordStep(tab: ManagedTab, step: string, ok: boolean): number {
  const timestamp = new Date().toISOString();
  const last = tab.steps.at(-1);
  if (last?.step === step && last.ok === ok) {
    tab.steps[tab.steps.length - 1] = {
      ...last,
      timestamp,
      count: last.count + 1,
    };
    return last.count + 1;
  }
  pushBounded(tab.steps, { timestamp, step, ok, count: 1 }, MAX_STEPS);
  return 1;
}

async function readTitle(tab: ManagedTab): Promise<string> {
  const timeout = Promise.withResolvers<string>();
  const timer = setTimeout(() => {
    timeout.resolve("");
  }, 1000);
  try {
    return reportText(await Promise.race([tab.page.title(), timeout.promise]));
  } catch {
    // A page that crashed or closed has no title to read.
    return "";
  } finally {
    clearTimeout(timer);
  }
}

/** Failed requests have their own list, with their addresses. */
function browserErrors(tab: ManagedTab): FailureReport["browserErrors"] {
  return tab.consoleLog
    .filter(
      (entry) =>
        entry.level === "error" &&
        !entry.text.startsWith("Failed to load resource"),
    )
    .slice(-MAX_LOG_ENTRIES)
    .map((entry) => ({
      timestamp: entry.timestamp,
      message: reportText(entry.text),
    }));
}

function mayRead(scope: ScopeName, report: FailureReport): boolean {
  return scope === "local" || scope === "hub" || report.scope === scope;
}

/** Records what each tab did, and saves the evidence when something fails. */
export class FailureReports {
  private readonly store: ReportStore;
  private readonly pending = new Map<string, Set<Promise<string>>>();
  private readonly recent = new Map<string, number>();

  constructor(
    private readonly options: {
      readonly host: string;
      readonly directory: string;
      readonly enabled: boolean;
      readonly onSaveError: (error: unknown) => void;
      readonly capabilityOverrides:
        | Readonly<Partial<Record<BrowserCapability, boolean>>>
        | undefined;
      readonly getOwnedTab: (scope: ScopeName, tabId: string) => OwnedTab;
    },
  ) {
    this.store = new ReportStore(options.directory);
  }

  init = () => this.store.init();

  /** Runs one step and reports its failure without delaying or changing it. */
  async track<T>(
    owned: OwnedTab,
    step: string,
    run: () => T | Promise<T>,
    options: StepOptions = {},
  ): Promise<T> {
    try {
      const result = await run();
      if (options.onlyFailures !== true) recordStep(owned.tab, step, true);
      return result;
    } catch (error) {
      this.fail(owned, step, error, options.typed);
      throw error;
    }
  }

  succeed = (tab: ManagedTab, step: string) => {
    recordStep(tab, step, true);
  };

  /** Saves in the background; `settle` waits for it before a tab closes. */
  fail(
    owned: OwnedTab,
    step: string,
    error: unknown,
    typed: readonly (string | undefined)[] = [],
  ): void {
    const failuresInARow = recordStep(owned.tab, step, false);
    if (
      !this.options.enabled ||
      owned.session.secretState.secretLocked ||
      isRoutine(error, failuresInARow)
    ) {
      return;
    }
    const message = error instanceof Error ? error.message : String(error);
    const reason = `${step}: ${withoutTypedText(message, typed)}`;
    if (this.isRepeat(owned.tab, reason)) return;
    void this.saveInBackground(owned, reason);
  }

  private isRepeat(tab: ManagedTab, reason: string): boolean {
    const now = Date.now();
    for (const [key, at] of this.recent) {
      if (now - at >= REPEAT_WINDOW_MS) this.recent.delete(key);
    }
    const key = `${tab.id} ${reportText(reason)}`;
    if (this.recent.has(key)) return true;
    this.recent.set(key, now);
    return false;
  }

  private async saveInBackground(
    owned: OwnedTab,
    reason: string,
  ): Promise<void> {
    const { id } = owned.tab;
    const saving = this.save(owned, "browser", reason);
    const pending = this.pending.get(id) ?? new Set<Promise<string>>();
    this.pending.set(id, pending.add(saving));
    try {
      await saving;
    } catch (error) {
      this.options.onSaveError(error);
    } finally {
      pending.delete(saving);
      if (pending.size === 0) this.pending.delete(id);
    }
  }

  /** Lets reports that still need the page finish; each has its own limit. */
  async settle(tabId: string): Promise<void> {
    await Promise.allSettled(
      this.pending.get(tabId) ?? new Set<Promise<string>>(),
    );
  }

  /** Reports a page the caller judged a failure. Null when reports are off. */
  async create(
    scope: ScopeName,
    input: CreateReportInput,
  ): Promise<string | null> {
    assertScopeCapability(scope, "browse", this.options.capabilityOverrides);
    const owned = this.options.getOwnedTab(scope, input.tabId);
    assertNotSecretLocked(owned.session, "createReport");
    if (!this.options.enabled) return null;
    return await this.save(owned, "caller", input.reason);
  }

  private async save(
    { tab, session }: OwnedTab,
    source: FailureReport["source"],
    reason: string,
  ): Promise<string> {
    const now = new Date();
    // Read before the first wait, so later steps do not blur the evidence.
    const evidence = {
      id: `rpt_${String(now.getTime())}_${randomBytes(4).toString("hex")}`,
      createdAt: now.toISOString(),
      host: this.options.host,
      scope: session.scope,
      profileName: session.profileName,
      agentId: session.agentId,
      sessionId: session.id,
      tabId: tab.id,
      source,
      reason: reportText(reason),
      url: reportUrl(tab.page.url()),
      steps: [...tab.steps],
      browserErrors: browserErrors(tab),
      failedRequests: tab.failedRequests.slice(-MAX_LOG_ENTRIES),
    };
    const [title, { screenshot, image }] = await Promise.all([
      readTitle(tab),
      captureReportScreenshot(tab.page),
    ]);
    await this.store.save({ ...evidence, title, screenshot }, image);
    return evidence.id;
  }

  private assertReader(scope: ScopeName): void {
    assertScopeCapability(
      scope,
      "readReports",
      this.options.capabilityOverrides,
    );
  }

  async list(
    scope: ScopeName,
    input: ListReportsInput,
  ): Promise<FailureReportSummary[]> {
    this.assertReader(scope);
    const query = input.query?.trim().toLowerCase() ?? "";
    const reports = await this.store.list();
    return reports
      .filter(
        (report) =>
          mayRead(scope, report) &&
          [
            report.id,
            report.url,
            report.title,
            report.reason,
            report.profileName ?? "",
          ].some((value) => value.toLowerCase().includes(query)),
      )
      .slice(0, input.limit)
      .map((report) => summarizeReport(report));
  }

  async get(scope: ScopeName, id: string): Promise<FailureReportDetail> {
    this.assertReader(scope);
    const report = await this.store.read(id);
    // Another scope's report looks the same as a missing one.
    if (report === null || !mayRead(scope, report)) {
      throw new BrowserNotFoundError(`Failure report "${id}" not found`);
    }
    const image = await this.store.readScreenshot(id);
    return { report, screenshotBase64: image?.toString("base64") ?? null };
  }
}
