import { ResolveVaultFieldRequestSchema } from "@shepherdjerred/browser/secret-fill-contract";
import { Hono } from "hono";
import { verifySecretToken } from "./crypto.ts";
import { extractRegistrableDomain, isAllowedTransportUrl } from "./domain.ts";
import { resolveLeaseField, slotsForApprovedItems } from "./resolve-field.ts";
import { createGuardInstaller, type GuardInstaller } from "./guard-release.ts";
import { createPermissionRoutes } from "./routes-permissions.ts";
import { type VaultStore, VaultStoreError } from "./store.ts";
import { type VaultRequestInput, VaultRequestInputSchema } from "./types.ts";
import type { PasskeyCheckConfig } from "./webauthn.ts";

function jsonError(error: unknown): {
  readonly status: number;
  readonly error: string;
} {
  if (error instanceof VaultStoreError) {
    return { status: error.status, error: error.message };
  }
  return {
    status: 400,
    error: error instanceof Error ? error.message : "Invalid vault request",
  };
}

function findPermittedItems(
  store: VaultStore,
  input: VaultRequestInput,
  domain: string,
): {
  readonly itemId: string;
  readonly identityItemId: string | null;
  readonly permissionId?: string;
} | null {
  const permitted = store.permissions.findFill({
    chatId: input.chatSessionId,
    kind: input.kind,
    domain,
  });
  if (permitted !== null || input.kind !== "login") return permitted;
  const grant = store.findActiveLoginGrant(domain, input.chatSessionId);
  return grant === null ? null : { itemId: grant.itemId, identityItemId: null };
}

/** Approves a fill that an earlier approval already covers. */
function tryAutoGrant(
  store: VaultStore,
  input: VaultRequestInput,
  domain: string,
  topOrigin: string,
): Record<string, unknown> | null {
  const items = findPermittedItems(store, input, domain);
  if (items === null) return null;
  const primary = store.getDecryptedItem(items.itemId);
  if (
    primary?.payload.kind !== input.kind ||
    primary.summary.policy === "deny"
  ) {
    return null;
  }
  const identity =
    items.identityItemId === null
      ? null
      : store.getDecryptedItem(items.identityItemId);
  const identityPayload =
    identity?.payload.kind === "identity" && identity.summary.policy !== "deny"
      ? identity.payload
      : null;

  const req = store.createOrReuseRequest({
    sessionId: input.sessionId,
    chatSessionId: input.chatSessionId,
    tabId: input.tabId,
    kind: input.kind,
    includeIdentity: identityPayload !== null,
    topUrl: input.topUrl,
    topOrigin,
    domain,
    reason: input.reason,
  });
  const approved = store.approveRequest({
    requestId: req.id,
    itemId: items.itemId,
    identityItemId: identityPayload === null ? null : items.identityItemId,
    fields: slotsForApprovedItems(primary.payload, identityPayload),
  });
  if (items.permissionId !== undefined) {
    store.permissions.markFilled(items.permissionId);
  }
  return {
    ok: true,
    status: "approved",
    requestId: approved.request.id,
    leaseId: approved.lease.id,
    fields: approved.lease.fields,
    domain,
    autoGranted: true,
  };
}

export function createRequestSocketApp(options: {
  readonly store: VaultStore;
  readonly brokerToken: string;
  readonly publicBaseUrl: string;
  /** Checks passkeys used on Iris's own page. */
  readonly webauthn: PasskeyCheckConfig;
  readonly guard?: GuardInstaller;
  readonly allowInsecureLocalhost?: boolean | undefined;
}): Hono {
  const app = new Hono();
  const baseUrl = options.publicBaseUrl.replace(/\/+$/u, "");

  app.use("*", async (c, next) => {
    const ok = await verifySecretToken(
      c.req.header("x-iris-broker-token"),
      options.brokerToken,
    );
    if (!ok) {
      return c.json({ ok: false, error: "Unauthorized broker token" }, 401);
    }
    return next();
  });

  app.route(
    "/v1",
    createPermissionRoutes({
      store: options.store,
      webauthn: options.webauthn,
      guard: options.guard ?? createGuardInstaller(),
    }),
  );

  app.post("/v1/requests", async (c) => {
    try {
      const input = VaultRequestInputSchema.parse(await c.req.json());
      if (
        !isAllowedTransportUrl(
          input.topUrl,
          options.allowInsecureLocalhost === true,
        )
      ) {
        return c.json(
          { ok: false, error: "Vault requests require HTTPS URLs" },
          400,
        );
      }
      const parsedUrl = new URL(input.topUrl);
      const domain = extractRegistrableDomain(input.topUrl);
      if (domain === null) {
        return c.json(
          { ok: false, error: "Unable to extract registrable domain" },
          400,
        );
      }

      const autoGranted = tryAutoGrant(
        options.store,
        input,
        domain,
        parsedUrl.origin,
      );
      if (autoGranted !== null) return c.json(autoGranted);

      const req = options.store.createOrReuseRequest({
        sessionId: input.sessionId,
        chatSessionId: input.chatSessionId,
        tabId: input.tabId,
        kind: input.kind,
        includeIdentity: input.kind === "card" ? input.includeIdentity : false,
        topUrl: input.topUrl,
        topOrigin: parsedUrl.origin,
        domain,
        reason: input.reason,
      });
      return c.json({
        ok: true,
        status: req.status,
        requestId: req.id,
        approvalUrl: `${baseUrl}/approve/${req.id}`,
        domain: req.domain,
        expiresAt: req.expiresAt,
      });
    } catch (error) {
      const e = jsonError(error);
      return c.json(
        { ok: false, error: e.error },
        e.status === 429 ? 429 : 400,
      );
    }
  });

  app.get("/v1/summary", (c) => {
    const grants = options.store.listDomainGrants();
    return c.json({
      ok: true,
      passkeysCount: options.store.listPasskeys().length,
      itemsCount: options.store.listItems().length,
      grantsCount: grants.length,
      pendingCount: options.store.listPendingRequests().length,
      grants: grants.slice(0, 12).map((g) => ({
        id: g.id,
        domain: g.domain,
        title: g.title,
        hint: g.hint,
        scope: g.scope,
        chatSessionId: g.chatSessionId,
        expiresAt: g.expiresAt,
      })),
    });
  });

  app.get("/v1/requests/pending", (c) => {
    const items = options.store.listPendingRequests().map((r) => ({
      ...r,
      approvalUrl: `${baseUrl}/approve/${r.id}`,
    }));
    return c.json({ ok: true, requests: items });
  });

  app.get("/v1/requests/:id/wait", async (c) => {
    const id = c.req.param("id");
    const rawTimeout = Number(c.req.query("timeoutMs") ?? "600000");
    const timeoutMs = Number.isFinite(rawTimeout)
      ? Math.max(500, Math.min(rawTimeout, 10 * 60 * 1000))
      : 600_000;
    const req = await options.store.waitForRequest(id, timeoutMs);
    if (req === null) {
      return c.json({ ok: false, error: "Request not found" }, 404);
    }
    return c.json({
      ok: true,
      requestId: req.id,
      status: req.status,
      leaseId: req.leaseId,
      fields: req.fields,
      domain: req.domain,
      approvalUrl: `${baseUrl}/approve/${req.id}`,
    });
  });

  app.post("/v1/requests/:id/deny", (c) => {
    try {
      const updated = options.store.denyRequest(c.req.param("id"));
      return c.json({ ok: true, status: updated.status });
    } catch (error) {
      const e = jsonError(error);
      return c.json(
        { ok: false, error: e.error },
        e.status === 404 ? 404 : 400,
      );
    }
  });

  return app;
}

export function createFillSocketApp(options: {
  readonly store: VaultStore;
  readonly browserToken: string;
  readonly allowInsecureLocalhost?: boolean | undefined;
}): Hono {
  const app = new Hono();

  app.use("*", async (c, next) => {
    const ok = await verifySecretToken(
      c.req.header("x-iris-browser-token"),
      options.browserToken,
    );
    if (!ok) {
      return c.json({ ok: false, error: "Unauthorized browser token" }, 401);
    }
    return next();
  });

  app.post("/v1/resolve-field", async (c) => {
    try {
      const input = ResolveVaultFieldRequestSchema.parse(await c.req.json());
      const resolved = resolveLeaseField({
        store: options.store,
        input,
        allowInsecureLocalhost: options.allowInsecureLocalhost,
      });
      return c.json({
        ok: true,
        value: resolved.value,
        sensitive: resolved.sensitive,
      });
    } catch (error) {
      const e = jsonError(error);
      const status = e.status === 403 ? 403 : e.status === 404 ? 404 : 400;
      return c.json({ ok: false, error: e.error }, status);
    }
  });

  return app;
}
