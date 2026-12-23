import {
  ActivityFailure,
  ApplicationFailure,
  log,
  sleep,
} from "@temporalio/workflow";
import { HA_OPTIONAL_MEDIA_PLAYER_ERROR_TYPE } from "#shared/infra/ha-errors.ts";
import {
  callOptionalMediaPlayerService,
  callServiceUnchecked,
} from "./util.ts";

function isOptionalMediaPlayerFailure(error: unknown): boolean {
  if (!(error instanceof ActivityFailure)) {
    return false;
  }
  const cause = error.cause;
  return (
    cause instanceof ApplicationFailure &&
    cause.type === HA_OPTIONAL_MEDIA_PLAYER_ERROR_TYPE
  );
}

/**
 * Calls a `media_player.*` service on an optional speaker, degrading cleanly
 * when the entity is missing or offline instead of failing the whole routine.
 */
export async function tryOptionalMediaPlayerService(
  service: string,
  data: Record<string, unknown>,
  contextLabel: string,
): Promise<boolean> {
  try {
    await callOptionalMediaPlayerService(service, data);
    return true;
  } catch (error: unknown) {
    if (!isOptionalMediaPlayerFailure(error)) {
      throw error;
    }
    log.warn(
      `${contextLabel}: optional media_player.${service} unavailable; continuing without that speaker`,
      { entityId: data["entity_id"] },
    );
    return false;
  }
}

export async function volumeUpBy(
  entityId: string,
  steps: number,
  delayBetweenSeconds: number,
): Promise<void> {
  for (let i = 0; i < steps; i += 1) {
    await callServiceUnchecked("media_player", "volume_up", {
      entity_id: entityId,
    });
    if (i < steps - 1) {
      await sleep(delayBetweenSeconds * 1000);
    }
  }
}
