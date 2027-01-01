import {
  CreateTaskInputSchema,
  type FillChoice,
  type PermissionTask,
  type TaskChoice,
  TaskChoiceSchema,
  UsePermissionInputSchema,
} from "@shepherdjerred/iris-protocol/permissions";
import { type Context, Hono } from "hono";
import { z } from "zod";
import { extractRegistrableDomain } from "./domain.ts";
import {
  describeGuardUpdate,
  GUARD_UPDATE_SCOPE,
  GuardReleaseInputSchema,
  type GuardInstaller,
} from "./guard-release.ts";
import { VaultStoreError, type VaultStore } from "./store.ts";
import type { StoredItem, StoredTask } from "./permission-rows.ts";
import { isOnceOnly } from "./store-permissions.ts";
import type { VaultItemKind } from "./types.ts";
import {
  AuthenticationResponseJsonSchema,
  beginPasskeyAssertion,
  finishPasskeyAssertion,
  type PasskeyCheckConfig,
} from "./webauthn.ts";

const VerifySchema = z.object({
  choice: TaskChoiceSchema,
  challengeId: z.string().min(1),
  response: AuthenticationResponseJsonSchema,
});

const MAX_WAIT_MS = 10 * 60 * 1000;

function listChoices(
  store: VaultStore,
  kind: VaultItemKind,
  domain: string,
): FillChoice[] {
  const items =
    kind === "login"
      ? store.listMatchingLogins(domain)
      : store.listItems(kind).filter((item) => item.policy !== "deny");
  return items.map(({ id, title, hint }) => ({ id, title, hint }));
}

function describeTask(store: VaultStore, task: StoredTask): PermissionTask {
  return {
    ...task,
    items: task.items.map((item) =>
      item.type === "action"
        ? item
        : {
            ...item,
            choices: listChoices(store, item.kind, item.domain),
            identityChoices: item.includeIdentity
              ? listChoices(store, "identity", item.domain)
              : [],
          },
    ),
    durations: task.items.every((item) => isOnceOnly(item))
      ? ["once"]
      : ["once", "chat", "all_30d", "always"],
  };
}

function toStoredItem(
  item: z.infer<typeof CreateTaskInputSchema>["items"][number],
): StoredItem {
  if (item.type === "action") {
    // The installer looks for this scope, so nothing else may be called by it.
    return item.kind === "guard_update" || item.scopeKey === GUARD_UPDATE_SCOPE
      ? describeGuardUpdate(item)
      : item;
  }
  const domain = extractRegistrableDomain(item.site);
  if (domain === null) {
    throw new VaultStoreError(400, `"${item.site}" is not a website`);
  }
  return {
    ...item,
    domain,
    includeIdentity: item.kind === "card" && item.includeIdentity,
  };
}

/** The person can only pick saved items of the right kind that fit the site. */
function assertChoiceFits(
  store: VaultStore,
  task: StoredTask,
  choice: TaskChoice,
): void {
  for (const [index, item] of task.items.entries()) {
    if (item.type === "action") continue;
    const fill = choice.fills[String(index)];
    const allowed = listChoices(store, item.kind, item.domain);
    if (!allowed.some((entry) => entry.id === fill?.itemId)) {
      throw new VaultStoreError(400, `Choose what to use on ${item.domain}`);
    }
    const identityId = fill?.identityItemId ?? null;
    if (
      identityId !== null &&
      !listChoices(store, "identity", item.domain).some(
        (entry) => entry.id === identityId,
      )
    ) {
      throw new VaultStoreError(400, "That address is not available");
    }
  }
}

/** What the passkey signs: this task, exactly as stored, and this choice. */
function bindingFor(task: StoredTask, choice: TaskChoice) {
  return {
    taskId: task.id,
    chatId: task.chatId,
    title: task.title,
    items: task.items,
    choice,
  };
}

const ErrorStatusSchema = z.union([
  z.literal(400),
  z.literal(403),
  z.literal(404),
  z.literal(409),
  z.literal(412),
  z.literal(429),
]);

function sendError(c: Context, error: unknown): Response {
  const known = ErrorStatusSchema.safeParse(
    error instanceof VaultStoreError ? error.status : 400,
  );
  return c.json(
    {
      ok: false,
      error: error instanceof Error ? error.message : "Invalid request",
    },
    known.success ? known.data : 400,
  );
}

/**
 * Task approvals for Iris's own page. The daemon passes these along, so every
 * approval is checked here against the passkey, never taken on its word.
 */
export function createPermissionRoutes(options: {
  readonly store: VaultStore;
  readonly webauthn: PasskeyCheckConfig;
  readonly guard: GuardInstaller;
}): Hono {
  const { store, webauthn, guard } = options;
  const { permissions } = store;
  const app = new Hono();
  app.onError((error, c) => sendError(c, error));

  app.post("/tasks", async (c) => {
    const input = CreateTaskInputSchema.parse(await c.req.json());
    const task = permissions.createTask({
      ...input,
      items: input.items.map((item) => toStoredItem(item)),
    });
    return c.json({ ok: true, task: describeTask(store, task) });
  });

  app.get("/tasks/pending", (c) =>
    c.json({
      ok: true,
      tasks: permissions
        .listPendingTasks()
        .map((task) => describeTask(store, task)),
    }),
  );

  app.get("/tasks/:id/wait", async (c) => {
    const timeoutMs = z.coerce
      .number()
      .int()
      .min(1)
      .max(MAX_WAIT_MS)
      .default(MAX_WAIT_MS)
      .parse(c.req.query("timeoutMs"));
    const task = await permissions.waitForTask(c.req.param("id"), timeoutMs);
    return c.json({ ok: true, task: describeTask(store, task) });
  });

  app.post("/tasks/:id/options", async (c) => {
    const task = permissions.requirePendingTask(c.req.param("id"));
    const choice = TaskChoiceSchema.parse(await c.req.json());
    assertChoiceFits(store, task, choice);
    const started = await beginPasskeyAssertion({
      store,
      cfg: webauthn,
      purpose: "approve",
      requestId: task.id,
      payloadBinding: bindingFor(task, choice),
    });
    return c.json({ ok: true, ...started });
  });

  app.post("/tasks/:id/verify", async (c) => {
    const task = permissions.requirePendingTask(c.req.param("id"));
    const body = VerifySchema.parse(await c.req.json());
    assertChoiceFits(store, task, body.choice);
    await finishPasskeyAssertion({
      store,
      cfg: webauthn,
      challengeId: body.challengeId,
      expectedPurpose: "approve",
      expectedRequestId: task.id,
      expectedPayloadBinding: bindingFor(task, body.choice),
      response: body.response,
    });
    const approved = permissions.approveTask(task.id, body.choice);
    return c.json({ ok: true, task: describeTask(store, approved) });
  });

  app.post("/tasks/:id/deny", (c) =>
    c.json({
      ok: true,
      task: describeTask(store, permissions.denyTask(c.req.param("id"))),
    }),
  );

  app.get("/permissions", (c) =>
    c.json({ ok: true, permissions: permissions.listPermissions() }),
  );

  app.post("/permissions/use", async (c) => {
    const input = UsePermissionInputSchema.parse(await c.req.json());
    return c.json({ ok: true, permission: permissions.useForAction(input) });
  });

  app.post("/permissions/covered", async (c) => {
    const input = CreateTaskInputSchema.pick({
      chatId: true,
      items: true,
    }).parse(await c.req.json());
    return c.json({
      ok: true,
      covered: input.items
        .map((item) => toStoredItem(item))
        .map(
          (item) =>
            permissions.isCovered(input.chatId, item) ||
            (item.type === "fill" &&
              item.kind === "login" &&
              store.findActiveLoginGrant(item.domain, input.chatId) !== null),
        ),
    });
  });

  app.get("/guard", async (c) =>
    c.json({ ok: true, sha256: await guard.current() }),
  );

  app.post("/guard", async (c) => {
    const input = GuardReleaseInputSchema.parse(await c.req.json());
    const approved = permissions.useForAction({
      chatId: input.chatId,
      scopeKey: GUARD_UPDATE_SCOPE,
      fingerprint: input.sha256,
      onceOnly: true,
    });
    if (approved === null) {
      throw new VaultStoreError(403, "That version was not approved");
    }
    await guard.install(input.path, input.sha256);
    return c.json({ ok: true });
  });

  // Turning something off only ever takes access away, so it needs no passkey.
  app.post("/permissions/:id/revoke", (c) => {
    permissions.revokePermission(c.req.param("id"));
    return c.json({ ok: true });
  });

  return app;
}
