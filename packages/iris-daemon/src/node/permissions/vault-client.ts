import { readFile } from "node:fs/promises";
import {
  PermissionSchema,
  PermissionTaskSchema,
  TaskChallengeSchema,
  type CreateTaskInput,
  type Permission,
  type PermissionTask,
  type TaskChallenge,
  type TaskChoice,
  type UsePermissionInput,
  type VerifyTaskInput,
} from "@shepherdjerred/iris-protocol/permissions";
import { z } from "zod";
import type { IrisDaemonConfig } from "#src/config/paths.ts";

const REQUEST_TIMEOUT_MS = 5000;
/** Copying and unpacking a few hundred megabytes. */
const INSTALL_TIMEOUT_MS = 2 * 60 * 1000;
const WAIT_TIMEOUT_MS = 10 * 60 * 1000;

/**
 * The vault's approval API. The daemon only passes things along: the vault
 * runs as root, stores every permission and checks each passkey itself.
 */
export type PermissionVault = {
  readonly createTask: (input: CreateTaskInput) => Promise<PermissionTask>;
  readonly waitForTask: (id: string) => Promise<PermissionTask>;
  readonly listPendingTasks: () => Promise<PermissionTask[]>;
  readonly startPasskey: (
    taskId: string,
    choice: TaskChoice,
  ) => Promise<TaskChallenge>;
  readonly verifyTask: (input: VerifyTaskInput) => Promise<PermissionTask>;
  readonly denyTask: (taskId: string) => Promise<PermissionTask>;
  readonly listPermissions: () => Promise<Permission[]>;
  readonly revokePermission: (id: string) => Promise<void>;
  /** Uses up a permission for once, or returns null when nothing covers it. */
  readonly usePermission: (
    input: UsePermissionInput,
  ) => Promise<Permission | null>;
  /** Which of these an earlier approval already covers, without using it. */
  readonly checkCovered: (
    input: Pick<CreateTaskInput, "chatId" | "items">,
  ) => Promise<boolean[]>;
  /** The installed guard's SHA-256, or null when there is none. */
  readonly readGuardVersion: () => Promise<string | null>;
  /** Installs a guard release whose SHA-256 was just approved. */
  readonly installGuard: (input: GuardReleaseInput) => Promise<void>;
};

export type GuardReleaseInput = {
  readonly chatId: string;
  readonly sha256: string;
  readonly path: string;
};

export type VaultSend = (
  url: string,
  init: BunFetchRequestInit,
) => Promise<Response>;

export async function readBrokerToken(
  tokenPath: string,
): Promise<string | null> {
  try {
    const token = await readFile(tokenPath, "utf8");
    const trimmed = token.trim();
    return trimmed.length > 0 ? trimmed : null;
  } catch {
    return null;
  }
}

const TaskReplySchema = z.object({ task: PermissionTaskSchema });
const TasksReplySchema = z.object({ tasks: z.array(PermissionTaskSchema) });
const PermissionReplySchema = z.object({
  permission: PermissionSchema.nullable(),
});
const PermissionsReplySchema = z.object({
  permissions: z.array(PermissionSchema),
});
const CoveredReplySchema = z.object({ covered: z.array(z.boolean()) });
const GuardReplySchema = z.object({ sha256: z.string().nullable() });
const DoneReplySchema = z.object({ ok: z.literal(true) });
const VaultErrorSchema = z.object({ error: z.string().min(1) });

async function readError(res: Response): Promise<string> {
  // An older vault has none of these routes and answers with plain text.
  if (res.headers.get("content-type")?.includes("application/json") === true) {
    const { error } = VaultErrorSchema.parse(await res.json());
    return error;
  }
  return res.status === 404
    ? "The vault on this Mac is too old to approve this. Jerred needs to run the vault upgrade that the last deploy printed."
    : `The vault answered with ${String(res.status)}`;
}

export function createPermissionVault(
  config: Pick<
    IrisDaemonConfig,
    "vaultBrokerTokenPath" | "vaultRequestSocketPath"
  >,
  send: VaultSend = fetch,
): PermissionVault {
  async function call<Reply>(
    route: string,
    schema: z.ZodType<Reply>,
    options: { readonly body?: unknown; readonly timeoutMs?: number } = {},
  ): Promise<Reply> {
    const token = await readBrokerToken(config.vaultBrokerTokenPath);
    if (token === null) {
      throw new Error("The vault is not set up on this Mac");
    }
    const res = await send(`http://vault.local/v1${route}`, {
      unix: config.vaultRequestSocketPath,
      method: options.body === undefined ? "GET" : "POST",
      headers: {
        "x-iris-broker-token": token,
        "content-type": "application/json",
      },
      ...(options.body === undefined
        ? {}
        : { body: JSON.stringify(options.body) }),
      // Bun drops a silent connection after 5 minutes, and a person may take 10.
      timeout: false,
      signal: AbortSignal.timeout(options.timeoutMs ?? REQUEST_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(await readError(res));
    return schema.parse(await res.json());
  }
  async function callTask(
    id: string,
    action: string,
    options: Parameters<typeof call>[2],
  ): Promise<PermissionTask> {
    const { task } = await call(
      `/tasks/${encodeURIComponent(id)}/${action}`,
      TaskReplySchema,
      options,
    );
    return task;
  }

  return {
    createTask: async (input) => {
      const { task } = await call("/tasks", TaskReplySchema, { body: input });
      return task;
    },
    waitForTask: (id) =>
      callTask(id, `wait?timeoutMs=${String(WAIT_TIMEOUT_MS)}`, {
        timeoutMs: WAIT_TIMEOUT_MS + 15_000,
      }),
    listPendingTasks: async () => {
      const { tasks } = await call("/tasks/pending", TasksReplySchema);
      return tasks;
    },
    startPasskey: (taskId, choice) =>
      call(
        `/tasks/${encodeURIComponent(taskId)}/options`,
        TaskChallengeSchema,
        { body: choice },
      ),
    verifyTask: ({ taskId, ...body }) => callTask(taskId, "verify", { body }),
    denyTask: (taskId) => callTask(taskId, "deny", { body: {} }),
    listPermissions: async () => {
      const { permissions } = await call(
        "/permissions",
        PermissionsReplySchema,
      );
      return permissions;
    },
    revokePermission: async (id) => {
      await call(
        `/permissions/${encodeURIComponent(id)}/revoke`,
        DoneReplySchema,
        { body: {} },
      );
    },
    usePermission: async (input) => {
      const { permission } = await call(
        "/permissions/use",
        PermissionReplySchema,
        { body: input },
      );
      return permission;
    },
    checkCovered: async (input) => {
      const { covered } = await call(
        "/permissions/covered",
        CoveredReplySchema,
        { body: input },
      );
      return covered;
    },
    readGuardVersion: async () => {
      const { sha256 } = await call("/guard", GuardReplySchema);
      return sha256;
    },
    installGuard: async (input) => {
      await call("/guard", DoneReplySchema, {
        body: input,
        timeoutMs: INSTALL_TIMEOUT_MS,
      });
    },
  };
}
