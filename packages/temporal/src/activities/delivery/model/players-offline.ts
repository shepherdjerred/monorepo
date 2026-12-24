import { z } from "zod";
import type { DeploymentDetail } from "@shepherdjerred/delivery/contract";
import { deliveryOperationId } from "#lib/delivery/selection.ts";
import {
  boundedKubectl,
  type Command,
} from "#activities/homelab/mining-reset-kubectl.ts";
import { recordStage, settleGate, stageOf } from "./stages.ts";

/** The TSMC server the gate holds; the reviewed target is fixed. */
const POD = "minecraft-tsmc-0";
const CONTAINER = "minecraft-tsmc";

/**
 * Longest one read may take. It must stay well under the step's heartbeat
 * limit: a hung `exec` otherwise fails the release instead of being asked again.
 */
const READ_TIMEOUT_MS = 30_000;

const PodSchema = z.object({
  status: z
    .object({
      phase: z.enum(["Pending", "Running", "Succeeded", "Failed", "Unknown"]),
      containerStatuses: z
        .array(
          z.object({
            name: z.string(),
            ready: z.boolean(),
            state: z
              .object({
                running: z.looseObject({}).optional(),
                waiting: z.looseObject({}).optional(),
                terminated: z.looseObject({}).optional(),
              })
              .optional(),
          }),
        )
        .optional(),
    })
    .optional(),
});

/** Who is connected, as the server console reports it. */
export type PlayerCount = { online: number; maximum: number };

export type PlayersOfflineEffects = {
  record: typeof recordStage;
  pods: () => Promise<unknown[]>;
  console: Command;
};

/** The console did not answer; nothing proves the server empty, so the gate keeps waiting. */
export class ConsoleUnanswered extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConsoleUnanswered";
  }
}

/** ANSI SGR sequences rcon-cli copies from the server's console formatting. */
const SGR = new RegExp(`${String.fromCodePoint(0x1b)}\\[[0-9;]*m`, "gu");

/**
 * Vanilla `minecraft:list`'s reply, with console colour codes removed. It
 * counts every connection the server holds, vanished staff included. The
 * Storm's own `/list` is not used: it hides vanished staff and adds the
 * waking-hours virtual host, who has no connection to wait for.
 */
export function parsePlayerList(output: string): PlayerCount {
  const text = output.replaceAll(SGR, "").trim();
  if (text === "")
    throw new ConsoleUnanswered("The Storm console answered list with nothing");
  const match =
    /^There are (?<online>\d+) of a max of (?<maximum>\d+) players online:/u.exec(
      text,
    );
  if (match?.groups === undefined)
    throw new Error(
      `The Storm console answered list with an unknown reply: ${JSON.stringify(text.slice(0, 200))}`,
    );
  const online = Number(match.groups["online"]);
  const maximum = Number(match.groups["maximum"]);
  if (online > maximum)
    throw new Error("The Storm console reports more players than its maximum");
  return { online, maximum };
}

async function readPlayers(command: Command): Promise<PlayerCount> {
  const result = await command([
    "exec",
    "-n",
    "minecraft-tsmc",
    POD,
    "-c",
    CONTAINER,
    "--",
    "rcon-cli",
    "minecraft:list",
  ]);
  if (result.exitCode !== 0)
    throw new ConsoleUnanswered(
      `The Storm console did not answer list (exit ${String(result.exitCode)})`,
    );
  return parsePlayerList(result.stdout);
}

/**
 * The server Pod, read from Kubernetes under the worker's `get` grant on
 * exactly this Pod. It is not read through Argo CD's resource tree: that
 * answers HTTP 500 whenever the Application's comparison fails, and the gate
 * must not depend on the health of the release it holds. An absent Pod is a
 * sleeping server; the worker's grant covers only this Pod, not the
 * StatefulSet, so its replica count cannot confirm that. Every other failure
 * fails the read, and with it the step.
 */
export async function readServerPod(command: Command): Promise<unknown[]> {
  const result = await command([
    "get",
    "pod",
    "-n",
    "minecraft-tsmc",
    POD,
    "-o",
    "json",
  ]);
  if (result.exitCode === 0) return [JSON.parse(result.stdout) as unknown];
  if (result.stderr.includes("(NotFound)")) return [];
  throw new Error(
    `Reading ${POD} failed (exit ${String(result.exitCode)}): ${result.stderr.trim()}`,
  );
}

const boundedRead = boundedKubectl(READ_TIMEOUT_MS);

const external: PlayersOfflineEffects = {
  record: recordStage,
  pods: async () => await readServerPod(boundedRead),
  console: boundedRead,
};

/** Readiness can fail while a server still has connected players. */
function serverState(pods: unknown[]): "asleep" | "stopped" | "unknown" {
  if (pods.length === 0) return "asleep";
  if (pods.length !== 1) throw new Error("Expected at most one server Pod");
  const { status } = PodSchema.parse(pods[0]);
  const state = status?.containerStatuses?.find(
    (container) => container.name === CONTAINER,
  )?.state;
  if (
    status?.phase !== "Unknown" &&
    state?.running === undefined &&
    (state?.waiting !== undefined) !== (state?.terminated !== undefined)
  )
    return "stopped";
  return "unknown";
}

/**
 * The players-offline gate. The sync that follows restarts the server, so the
 * step waits until nobody is connected: an absent Pod or a container known to
 * be stopped is empty; otherwise the console must report zero. Readiness alone
 * cannot prove existing connections are gone. While players
 * are online the running stage names their count, and the executor asks again
 * on its next tick; the empty reading is the step's evidence. A player who
 * joins between that reading and the restart is disconnected by it, as every
 * restart did before the gate.
 */
export async function runPlayersOfflineStep(
  current: DeploymentDetail,
  key: string,
  effects: PlayersOfflineEffects = external,
): Promise<{ waiting: boolean }> {
  const operationId = deliveryOperationId(
    `${current.deployment.id}:players-offline`,
  );
  if (stageOf(current, key) === undefined)
    await effects.record(current, key, "running", { operationId });
  const wait = async (reason: string) => {
    await effects.record(current, key, "running", {
      operationId,
      message: `${key}: ${reason}`,
    });
    return { waiting: true };
  };
  let reading;
  try {
    const state = serverState(await effects.pods());
    reading =
      state === "unknown"
        ? {
            server: "serving" as const,
            ...(await readPlayers(effects.console)),
          }
        : { server: state, online: 0 };
  } catch (error) {
    if (error instanceof ConsoleUnanswered) return await wait(error.message);
    throw error;
  }
  if (reading.online > 0)
    return await wait(
      `waiting for ${String(reading.online)} player(s) to leave`,
    );
  return await settleGate(effects.record, current, key, {
    operationId,
    evidence: [
      {
        kind: "runtime",
        operationId,
        summary: JSON.stringify({ adapter: "players-offline", ...reading }),
      },
    ],
  });
}
