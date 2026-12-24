import {
  type BrowserLeaseTeardownResult,
  reapBrowserLeaseTarget,
} from "#lib/browser/spawn.ts";
import {
  type PinchtabLeaseTeardownResult,
  reapPinchtabLeaseTarget,
} from "#lib/pinchtab-cli/client.ts";
import type { PinchtabClientOptions } from "#lib/pinchtab-cli/http.ts";
import type {
  ClassifiedLease,
  Lease,
  TendActionOutcome,
  TendCandidate,
} from "./types.ts";

export async function teardownExternalLease(options: {
  readonly label: string;
  readonly item: ClassifiedLease;
  readonly candidate: TendCandidate;
  readonly reap: (target: string) => Promise<BrowserLeaseTeardownResult>;
  readonly warnings: string[];
}): Promise<TendActionOutcome | null> {
  const teardown = await options.reap(options.item.lease.target);
  if (!teardown.ok) {
    return {
      candidate: options.candidate,
      status: "failed",
      ...(teardown.detail === undefined ? {} : { detail: teardown.detail }),
    };
  }
  if (teardown.skipped === true && teardown.detail !== undefined) {
    options.warnings.push(
      `${options.label} lease ${options.item.lease.id} (${options.item.lease.target}): ${teardown.detail}`,
    );
  }
  return null;
}

export async function teardownLeaseTarget(options: {
  readonly lease: Lease;
  readonly onTailscaleServe: (target: string) => Promise<void>;
  readonly pinchtab?: PinchtabClientOptions | undefined;
}): Promise<string | null> {
  switch (options.lease.kind) {
    case "tailscale-serve": {
      await options.onTailscaleServe(options.lease.target);
      return null;
    }
    case "browser": {
      const res = await reapBrowserLeaseTarget(options.lease.target);
      return !res.ok && res.detail !== undefined ? res.detail : null;
    }
    case "pinchtab": {
      const res = await reapPinchtabLeaseTarget(
        options.lease.target,
        options.pinchtab,
      );
      return !res.ok && res.detail !== undefined ? res.detail : null;
    }
    case "cloudflared":
    case "dir":
    case "docker-container":
    case "process":
    case "temporal":
      return null;
  }
}

export type ExternalLeaseReapers = {
  readonly reapBrowser: (target: string) => Promise<BrowserLeaseTeardownResult>;
  readonly reapPinchtab: (
    target: string,
  ) => Promise<PinchtabLeaseTeardownResult>;
};
