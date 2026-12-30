import type { AccessibilitySnapshotInput } from "#contract/accessibility-schemas.ts";
import type * as Wire from "#contract/schemas.ts";
import type { BrowserEngineAdapter } from "#engine/adapter.ts";
import {
  buildAccessibilitySnapshot,
  capturePage,
  type ScanContext,
} from "./accessibility/snapshot.ts";
import type { EventLog } from "./event-log.ts";
import type { FailureReports } from "./failure-reports.ts";
import { describeAction, describeWait } from "./report-redaction.ts";
import { runAction } from "./run-action.ts";
import { scrubLockedText } from "./secret-state.ts";
import { buildTabSnapshot } from "./tab-actions.ts";
import { evaluateOnTab, readTabText, waitOnTab } from "./tab-queries.ts";
import type { ManagedTab, OwnedTab } from "./types.ts";

/** What a caller does to an open page, each step on its failure timeline. */
export class TabOperations {
  constructor(
    private readonly options: {
      readonly adapter: BrowserEngineAdapter;
      readonly tabs: Map<string, ManagedTab>;
      readonly events: EventLog;
      readonly reports: FailureReports;
      readonly idpiMode: Wire.IdpiBlockMode;
      readonly extraTrustedDomains: readonly string[];
    },
  ) {}

  private scanContext({ tab, session }: OwnedTab): ScanContext {
    const { events, extraTrustedDomains } = this.options;
    return {
      tab,
      extraTrustedDomains,
      onWarning: (url, detail) => {
        events.recordTab(
          "idpi_warning",
          session,
          scrubLockedText(session, url),
          scrubLockedText(session, detail),
        );
      },
      onBlocked: (url, detail) => {
        events.recordTab(
          "idpi_blocked",
          session,
          scrubLockedText(session, url),
          scrubLockedText(session, detail),
        );
      },
    };
  }

  wait(owned: OwnedTab, input: Wire.WaitInput) {
    return this.options.reports.track(owned, describeWait(input), () =>
      waitOnTab(owned.tab, input),
    );
  }

  text(owned: OwnedTab, maxChars: number) {
    const { idpiMode, reports } = this.options;
    return reports.track(owned, "read text", () =>
      readTabText({
        ...this.scanContext(owned),
        session: owned.session,
        maxChars,
        idpiMode,
      }),
    );
  }

  snapshot(owned: OwnedTab, input: Wire.SnapshotInput) {
    const { adapter, idpiMode, reports } = this.options;
    return reports.track(owned, "read page", () =>
      buildTabSnapshot({
        ...this.scanContext(owned),
        session: owned.session,
        adapter,
        input,
        idpiMode,
      }),
    );
  }

  accessibilitySnapshot(owned: OwnedTab, input: AccessibilitySnapshotInput) {
    return this.options.reports.track(owned, "read page", () =>
      buildAccessibilitySnapshot(this.scanContext(owned), input),
    );
  }

  capture(owned: OwnedTab) {
    return this.options.reports.track(owned, "read page", () =>
      capturePage(this.scanContext(owned)),
    );
  }

  action(owned: OwnedTab, input: Wire.ActionInput) {
    const { adapter, events, reports, tabs } = this.options;
    return reports.track(
      owned,
      describeAction(input, owned.tab.refLabels),
      () =>
        runAction({
          adapter,
          ...owned,
          tabs,
          input,
          onError: (url, detail) => {
            events.recordTab("action_error", owned.session, url, detail);
          },
        }),
      { typed: [input.text, input.value] },
    );
  }

  evaluate({ tab, session }: OwnedTab, input: Wire.EvaluateInput) {
    const { extraTrustedDomains, idpiMode, reports } = this.options;
    return reports.track(
      { tab, session },
      "run script",
      () => evaluateOnTab({ tab, input, idpiMode, extraTrustedDomains }),
      { onlyFailures: true },
    );
  }
}
