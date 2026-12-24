import { z } from "zod/v4";
import type { RedditAccountFailureSignal } from "#activities/promotion/reddit-discovery/browser-reader.ts";
import {
  browserHttpError,
  type PromotionBrowserConnection,
  requestPromotionBrowser,
} from "./browser-connection.ts";
import { PromotionBrowserHttpError } from "./browser-http-error.ts";

export type RedditAccountFailureDetail = {
  source?: string | undefined;
  occurrenceId?: string | null | undefined;
  url?: string | null | undefined;
  signal?: RedditAccountFailureSignal | undefined;
  message?: string | undefined;
};

export type PromotionBrowserOptions = {
  signal: AbortSignal;
  profile?: string;
  temporaryProfile?: true;
  captureChallenges?: false;
  beforeRedditNavigation?: () => Promise<void>;
  redditAccount?: {
    failure: (failure: {
      kind: "rate-limit" | "challenge" | "logged-out";
      retryAt: string | null;
      detail?: RedditAccountFailureDetail | undefined;
    }) => Promise<void>;
    success: () => Promise<void>;
    stopComposer?: (error: Error) => void;
  };
};

const PROFILE_CLEANUP_MS = 20_000;
/** How long a create request that lost its reply may still take effect. */
const LATE_CREATION_MS = 1000;

const Profile = z.object({
  name: z.string(),
  state: z.enum(["stopped", "starting", "running", "stopping", "deleting"]),
});

function profilePath(name: string): string {
  return `/v1/profiles/${encodeURIComponent(name)}`;
}

function missing(error: PromotionBrowserHttpError): boolean {
  return error.status === 404;
}

/** Whether the service proved that it created nothing. */
function creationWasRejected(error: unknown): boolean {
  return (
    error instanceof PromotionBrowserHttpError &&
    ((error.status >= 400 && error.status < 500) ||
      (error.code === "profile_create_failed" &&
        error.details["outcome"] === "rejected"))
  );
}

export class PromotionBrowserProfile {
  readonly name: string;
  private readonly temporary: boolean;
  private ownership: "none" | "created" | "uncertain" = "none";
  private prepared = false;

  constructor(options: {
    account: string;
    profile?: string | undefined;
    temporaryProfile?: true | undefined;
  }) {
    if (options.temporaryProfile === true && options.profile !== undefined)
      throw new Error("Temporary profiles cannot reuse a supplied profile");
    this.temporary = options.temporaryProfile === true;
    this.name = this.temporary
      ? `storm-public-${crypto.randomUUID()}`
      : (options.profile ?? `storm-promotion-${options.account}`);
  }

  /** Makes the profile exist. A temporary one must be new to be used. */
  async prepare(
    json: (suffix: string, body?: unknown) => Promise<unknown>,
  ): Promise<void> {
    if (this.prepared) return;
    if (this.temporary) this.ownership = "uncertain";
    try {
      const reply = z.object({ name: z.string(), created: z.boolean() }).parse(
        await json("/v1/profiles", {
          name: this.name,
          exclusive: this.temporary,
        }),
      );
      if (reply.name !== this.name || (this.temporary && !reply.created))
        throw new Error("Browser returned a different or existing profile");
    } catch (error) {
      if (creationWasRejected(error)) this.ownership = "none";
      throw error;
    }
    if (this.temporary) this.ownership = "created";
    this.prepared = true;
  }

  async close(connection: PromotionBrowserConnection): Promise<boolean> {
    if (this.ownership === "none") return false;
    await disposeTemporaryPromotionProfile({
      ...connection,
      profile: this.name,
      creationUncertain: this.ownership === "uncertain",
    });
    this.ownership = "none";
    return true;
  }
}

/**
 * Stops and deletes an anonymous profile, then confirms that it is gone. Only
 * the unpredictable profile created by this caller may be removed.
 */
export async function disposeTemporaryPromotionProfile(input: {
  baseUrl: string;
  token: string;
  profile: string;
  /** The create request had no usable reply, so its profile may appear late. */
  creationUncertain: boolean;
}): Promise<void> {
  const name = z
    .string()
    .regex(/^storm-public-[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/)
    .parse(input.profile);
  const resource = profilePath(name);
  // Task cancellation must not cancel cleanup of its own browser resources.
  const signal = AbortSignal.timeout(PROFILE_CLEANUP_MS);
  const started = Date.now();
  const request = async (
    suffix: string,
    method: "GET" | "POST" | "DELETE",
    accepted: (error: PromotionBrowserHttpError) => boolean,
  ) => {
    const response = await requestPromotionBrowser(input, suffix, {
      method,
      signal,
    });
    if (response.ok) return response;
    const error = await browserHttpError(suffix, response);
    if (accepted(error)) return null;
    throw new Error(
      `Anonymous browser cleanup ${suffix} HTTP ${String(response.status)}`,
      { cause: error },
    );
  };
  const read = async () => {
    const response = await request(resource, "GET", missing);
    if (response === null) return null;
    const profile = Profile.parse(await response.json());
    if (profile.name !== name)
      throw new Error("Anonymous profile identity changed before cleanup");
    return profile;
  };
  let seen = false;
  for (;;) {
    const profile = await read();
    if (profile === null) {
      const settled =
        seen ||
        !input.creationUncertain ||
        Date.now() - started >= LATE_CREATION_MS;
      if (settled) return;
    } else {
      seen = true;
      if (profile.state === "running")
        await request(`${resource}/stop`, "POST", missing);
      // Chrome may not have let go of the files yet; if so, look again.
      else if (profile.state === "stopped")
        await request(
          resource,
          "DELETE",
          (error) => missing(error) || error.code === "profile_in_use",
        );
    }
    if (signal.aborted)
      throw new Error(
        `Anonymous profile was not deleted in time; it is ${profile?.state ?? "missing"}`,
      );
    await Bun.sleep(100);
  }
}

/** Failures the account state already holds, so nothing records them twice. */
export const recordedFailures = new WeakSet<object>();
