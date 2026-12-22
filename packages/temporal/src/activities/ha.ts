import { Context } from "@temporalio/activity";
import { ApplicationFailure } from "@temporalio/common";
import { z } from "zod";
import {
  HaApiError,
  HaNotFoundError,
  HomeAssistantRestClient,
  type EntityState,
} from "@shepherdjerred/home-assistant";
import {
  HA_ENTITY_NOT_FOUND_ERROR_TYPE,
  HA_OPTIONAL_MEDIA_PLAYER_ERROR_TYPE,
} from "#shared/infra/ha-errors.ts";
import {
  classifyVacuumStartEvidence,
  type VacuumStartEvidence,
} from "#shared/infra/vacuum-evidence.ts";
import { readHaCredentials } from "#lib/ha/env.ts";
import { christmasTreeConfig } from "#config/christmas-tree.ts";
import { withBoundedTemporalClient } from "#client";
import {
  CHRISTMAS_PLAYLIST_MEMO_KEY,
  RECENT_CHRISTMAS_PLAYLIST_SCAN_LIMIT,
} from "#shared/infra/christmas-music.ts";
import { parseTemporalNamespace } from "#shared/infra/temporal-namespace.ts";

const HA_REQUEST_TIMEOUT_MS = 25_000;
const VISIBILITY_LIST_TIMEOUT_MS = 10_000;

export function extractChristmasPlaylistFromMemo(
  memo: Record<string, unknown> | undefined,
): string | undefined {
  const value = memo?.[CHRISTMAS_PLAYLIST_MEMO_KEY];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function haRequestSignal(): AbortSignal {
  return AbortSignal.any([
    AbortSignal.timeout(HA_REQUEST_TIMEOUT_MS),
    Context.current().cancellationSignal,
  ]);
}

// Activity signatures stay monomorphic (Temporal's proxyActivities rejects
// generic methods), so the runtime client is the loose default. Compile-time
// type safety lives in src/workflows/ha/util.ts, which wraps each activity
// with schema-parameterized signatures that forward through as strings.
let cachedClient: HomeAssistantRestClient | undefined;
const MediaPlayerEntityId = z.string().startsWith("media_player.");

function getClient(): HomeAssistantRestClient {
  if (cachedClient !== undefined) {
    return cachedClient;
  }
  cachedClient = new HomeAssistantRestClient(readHaCredentials());
  return cachedClient;
}

function optionalMediaPlayerEntityIds(data: Record<string, unknown>): string[] {
  const groupMembers = data["group_members"];
  if (Array.isArray(groupMembers)) {
    return groupMembers.flatMap((value) => {
      const result = MediaPlayerEntityId.safeParse(value);
      return result.success ? [result.data] : [];
    });
  }

  const entityId = data["entity_id"];
  const result = MediaPlayerEntityId.safeParse(entityId);
  return result.success ? [result.data] : [];
}

function isOptionalMediaPlayerUnavailable(
  error: HaApiError,
  data: Record<string, unknown>,
): boolean {
  if (error.status !== 404 && error.status < 500) {
    return false;
  }
  const text = `${error.message}\n${error.body}`;
  return (
    optionalMediaPlayerEntityIds(data).some((entityId) =>
      text.toLowerCase().includes(entityId.toLowerCase()),
    ) && /unavailable|not found|does not exist|offline/i.test(text)
  );
}

export type HaActivities = typeof haActivities;

export const haActivities = {
  async getVacuumStartEvidence(
    entityId: string,
    requestedAt: string,
  ): Promise<VacuumStartEvidence> {
    const start = new Date(requestedAt);
    const end = new Date();
    if (
      !entityId.startsWith("vacuum.") ||
      !Number.isFinite(start.getTime()) ||
      start > end ||
      end.getTime() - start.getTime() > 15 * 60 * 1000
    ) {
      throw ApplicationFailure.nonRetryable(
        "Invalid vacuum evidence window",
        "VacuumEvidenceWindowError",
      );
    }
    const client = getClient();
    const [current, history, logbook] = await Promise.all([
      client.getState(entityId, { signal: haRequestSignal() }),
      client.getHistory([entityId], {
        start,
        end,
        significantChangesOnly: true,
        signal: haRequestSignal(),
      }),
      client.getLogbook(entityId, start, end, { signal: haRequestSignal() }),
    ]);
    return classifyVacuumStartEvidence(entityId, requestedAt, current, {
      history,
      logbook,
    });
  },
  async getEntityState(entityId: string): Promise<EntityState> {
    try {
      return await getClient().getState(entityId, {
        signal: haRequestSignal(),
      });
    } catch (error: unknown) {
      // Retyped, not made terminal. A bare HaNotFoundError crosses the activity
      // boundary as an untyped failure, so a workflow cannot tell a missing
      // entity from any other error; the type is what makes that possible.
      // It stays retryable because HA answers this endpoint before every
      // integration has registered its entities, so a 404 during a restart or
      // integration reload is routinely transient. Only an entity still absent
      // after the caller's whole retry budget reaches the workflow.
      if (error instanceof HaNotFoundError) {
        throw ApplicationFailure.retryable(
          `Home Assistant has no entity ${entityId}`,
          HA_ENTITY_NOT_FOUND_ERROR_TYPE,
        );
      }
      throw error;
    }
  },

  async getStates(): Promise<EntityState[]> {
    return getClient().getStates({ signal: haRequestSignal() });
  },

  async callService(
    domain: string,
    service: string,
    data: Record<string, unknown>,
  ): Promise<void> {
    await getClient().callService(domain, service, data, {
      signal: haRequestSignal(),
    });
    console.warn(`Called HA service: ${domain}.${service}`);
  },

  async callOptionalMediaPlayerService(
    service: string,
    data: Record<string, unknown>,
  ): Promise<void> {
    try {
      await getClient().callService("media_player", service, data, {
        signal: haRequestSignal(),
      });
      console.warn(`Called HA service: media_player.${service}`);
    } catch (error: unknown) {
      // A missing media entity or a Sonos integration/device failure is a
      // known degraded condition for optional speakers. Keep the failure
      // retryable so transient HA reloads get the normal activity retry budget,
      // then expose it as a stable type for the workflow to handle.
      if (
        error instanceof HaApiError &&
        isOptionalMediaPlayerUnavailable(error, data)
      ) {
        throw ApplicationFailure.retryable(
          `Home Assistant media_player.${service} is unavailable (${String(error.status)})`,
          HA_OPTIONAL_MEDIA_PLAYER_ERROR_TYPE,
        );
      }
      throw error;
    }
  },

  async sendNotification(title: string, message: string): Promise<void> {
    await getClient().callService(
      "notify",
      "notify",
      { title, message },
      { signal: haRequestSignal() },
    );
    console.warn(`Sent notification: ${title}`);
  },

  async setPetCareNotification(input: {
    entityId: string;
    title: string;
    message: string;
    active: boolean;
    sendPush: boolean;
  }): Promise<void> {
    if (!input.active) {
      await getClient().callService(
        "persistent_notification",
        "dismiss",
        {
          notification_id: input.entityId,
        },
        { signal: haRequestSignal() },
      );
      return;
    }

    await getClient().callService(
      "persistent_notification",
      "create",
      {
        notification_id: input.entityId,
        title: input.title,
        message: input.message,
      },
      { signal: haRequestSignal() },
    );
    if (input.sendPush) {
      await getClient().callService(
        "notify",
        "mobile_app_jerreds_iphone",
        {
          title: input.title,
          message: input.message,
          data: { tag: input.entityId },
        },
        { signal: haRequestSignal() },
      );
    }
  },

  async getEntitiesInDomain(domain: string): Promise<EntityState[]> {
    const prefix = `${domain}.`;
    const states = await getClient().getStates({ signal: haRequestSignal() });
    return states.filter((state) => state.entity_id.startsWith(prefix));
  },

  async isChristmasTreeEnabled(): Promise<boolean> {
    const config = await christmasTreeConfig();
    return config.enabled;
  },

  async getRecentChristmasPlaylists(
    limit: number = RECENT_CHRISTMAS_PLAYLIST_SCAN_LIMIT,
  ): Promise<string[]> {
    const namespace = parseTemporalNamespace(Bun.env["TEMPORAL_NAMESPACE"]);
    return withBoundedTemporalClient(
      namespace,
      VISIBILITY_LIST_TIMEOUT_MS,
      async (client) => {
        const recent: string[] = [];
        let scanned = 0;
        for await (const execution of client.workflow.list({
          query:
            'WorkflowType = "welcomeHome" AND ExecutionStatus = "Completed"',
          pageSize: limit,
        })) {
          scanned += 1;
          const url = extractChristmasPlaylistFromMemo(execution.memo);
          if (url !== undefined) {
            recent.push(url);
          }
          if (scanned >= limit) break;
        }
        return recent;
      },
    );
  },
};
