import { type Context, Hono } from "hono";
import { z } from "zod";
import { areEquivalentDomains } from "./domain.ts";
import { slotsForApprovedItems } from "./resolve-field.ts";
import {
  OP_COOKIE_NAME,
  registerAdminAndPasskeyRoutes,
  sendVaultError,
} from "./routes-admin.ts";
import type { VaultStore } from "./store.ts";
import { SyncPayloadSchema } from "./types.ts";
import { renderApprovePage } from "./ui/approve-page.ts";
import { getVaultClientJs } from "./ui/client-asset.ts";
import { renderHomePage, renderSetupPage } from "./ui/home-page.ts";
import {
  AuthenticationResponseJsonSchema,
  beginPasskeyAssertion,
  finishPasskeyAssertion,
  type WebAuthnConfig,
} from "./webauthn.ts";

const TaskIdSchema = z.string().regex(/^[\w-]{1,100}$/u);

const GrantScopeSchema = z.enum(["once", "chat", "30d"]);

const ApproveSelectionSchema = z.object({
  itemId: z.string().min(1),
  identityItemId: z.string().min(1).nullable().optional(),
  rememberDays: z.number().int().min(0).max(30).default(0),
  grantScope: GrantScopeSchema.optional(),
});

function resolveGrantPolicy(
  kind: string,
  sel: z.infer<typeof ApproveSelectionSchema>,
): {
  readonly grantScope: "once" | "chat" | "30d";
  readonly rememberDays: number;
} {
  if (kind !== "login") {
    return { grantScope: "once", rememberDays: 0 };
  }
  const grantScope = sel.grantScope ?? (sel.rememberDays > 0 ? "30d" : "once");
  const rememberDays =
    grantScope === "30d" ? (sel.rememberDays > 0 ? sel.rememberDays : 30) : 0;
  return { grantScope, rememberDays };
}

const ApproveVerifySchema = ApproveSelectionSchema.extend({
  challengeId: z.string().min(1),
  response: AuthenticationResponseJsonSchema,
});

function readCookie(req: Request, name: string): string | null {
  const header = req.headers.get("cookie") ?? "";
  for (const part of header.split(";")) {
    const trimmed = part.trim();
    const prefix = `${name}=`;
    if (trimmed.startsWith(prefix)) {
      return decodeURIComponent(trimmed.slice(prefix.length));
    }
  }
  return null;
}

function resolveApprovedIdentity(
  store: VaultStore,
  reqKind: string,
  identityItemId: string | null | undefined,
) {
  if (
    reqKind !== "card" ||
    identityItemId === null ||
    identityItemId === undefined
  ) {
    return null;
  }
  const rec = store.getDecryptedItem(identityItemId);
  return rec?.payload.kind === "identity"
    ? { id: rec.summary.id, payload: rec.payload }
    : null;
}

function registerApproveRoutes(
  app: Hono,
  store: VaultStore,
  webauthn: WebAuthnConfig,
): void {
  app.post("/api/approve/:requestId/options", async (c) => {
    try {
      const requestId = c.req.param("requestId");
      const req = store.getRequest(requestId);
      if (req?.status !== "pending") {
        return c.json({ ok: false, error: "Pending request not found" }, 404);
      }
      const sel = ApproveSelectionSchema.parse(await c.req.json());
      const { grantScope, rememberDays } = resolveGrantPolicy(req.kind, sel);
      const res = await beginPasskeyAssertion({
        store,
        cfg: webauthn,
        purpose: "approve",
        requestId,
        payloadBinding: {
          requestId,
          itemId: sel.itemId,
          identityItemId: sel.identityItemId ?? null,
          rememberDays,
          grantScope,
        },
      });
      return c.json({ ok: true, ...res });
    } catch (error) {
      return sendVaultError(c, error);
    }
  });

  app.post("/api/approve/:requestId/verify", async (c) => {
    try {
      const requestId = c.req.param("requestId");
      const req = store.getRequest(requestId);
      if (req?.status !== "pending") {
        return c.json({ ok: false, error: "Pending request not found" }, 404);
      }
      const body = ApproveVerifySchema.parse(await c.req.json());
      const { grantScope, rememberDays } = resolveGrantPolicy(req.kind, body);
      await finishPasskeyAssertion({
        store,
        cfg: webauthn,
        challengeId: body.challengeId,
        expectedPurpose: "approve",
        expectedRequestId: requestId,
        expectedPayloadBinding: {
          requestId,
          itemId: body.itemId,
          identityItemId: body.identityItemId ?? null,
          rememberDays,
          grantScope,
        },
        response: body.response,
      });

      const primary = store.getDecryptedItem(body.itemId);
      if (
        primary?.summary.kind !== req.kind ||
        primary.summary.policy === "deny"
      ) {
        return c.json(
          { ok: false, error: "Selected item is invalid or denied" },
          400,
        );
      }
      const identity = resolveApprovedIdentity(
        store,
        req.kind,
        body.identityItemId,
      );
      const isCrossDomainLogin =
        req.kind === "login" &&
        !primary.summary.domains.some((d) =>
          areEquivalentDomains(d, req.domain),
        );
      const approved = store.approveRequest({
        requestId,
        itemId: primary.summary.id,
        identityItemId: identity?.id ?? null,
        fields: slotsForApprovedItems(
          primary.payload,
          identity?.payload ?? null,
        ),
        rememberDays,
        grantScope,
        ...(isCrossDomainLogin ? { auditNote: "override=cross_domain" } : {}),
      });
      return c.json({
        ok: true,
        leaseId: approved.lease.id,
        fields: approved.lease.fields,
      });
    } catch (error) {
      return sendVaultError(c, error);
    }
  });

  app.post("/api/approve/:requestId/deny", (c) => {
    try {
      const updated = store.denyRequest(c.req.param("requestId"));
      return c.json({ ok: true, status: updated.status });
    } catch (error) {
      return sendVaultError(c, error);
    }
  });
}

function registerHtmlRoutes(params: {
  readonly app: Hono;
  readonly store: VaultStore;
  readonly isAdminUnlocked: (c: Context) => boolean;
  readonly irisUrl?: string | undefined;
}): void {
  const { app, store, isAdminUnlocked, irisUrl } = params;
  app.get("/", (c) =>
    c.html(
      renderHomePage({
        passkeys: store.listPasskeys(),
        adminUnlocked: isAdminUnlocked(c),
        pending: store.listPendingRequests(),
        items: store.listItems(),
        grants: store.listDomainGrants(),
        syncTokens: store.listSyncTokens(),
        audit: store.listAudit(30),
        irisUrl,
      }),
    ),
  );
  app.get("/setup", (c) =>
    c.html(
      renderSetupPage({
        passkeys: store.listPasskeys(),
        adminUnlocked: isAdminUnlocked(c),
        irisUrl,
      }),
    ),
  );
  // Iris for iPhone can't ask for a passkey, and opens only the vault's links in
  // Safari. This sends Safari on to the same request in Iris.
  app.get("/task/:taskId", (c) => {
    const task = TaskIdSchema.safeParse(c.req.param("taskId"));
    if (irisUrl === undefined || !task.success) {
      return c.text("Approval not found", 404);
    }
    const target = new URL("/", irisUrl);
    target.searchParams.set("irisApproval", "1");
    target.searchParams.set("irisApprovalId", task.data);
    return c.redirect(target.href);
  });
  app.get("/approve/:requestId", (c) => {
    const req = store.getRequest(c.req.param("requestId"));
    if (req === null) return c.text("Approval request not found", 404);
    const allItems = store
      .listItems(req.kind)
      .filter((item) => item.policy !== "deny");
    const candidates =
      req.kind === "login" ? store.listMatchingLogins(req.domain) : allItems;
    const identities = store
      .listItems("identity")
      .filter((item) => item.policy !== "deny");
    return c.html(
      renderApprovePage({
        request: req,
        candidates,
        allItems,
        identities,
        irisUrl,
        popupMode: c.req.query("popup") === "1",
      }),
    );
  });
}

export function createVaultWebApp(options: {
  readonly store: VaultStore;
  readonly webauthn: WebAuthnConfig;
  readonly irisUrl?: string | undefined;
  readonly clientJsOverride?: string | undefined;
  readonly requireTailscaleHeader?: boolean | undefined;
}): Hono {
  const app = new Hono();
  const requireTailscale = options.requireTailscaleHeader !== false;

  app.use("*", async (c, next) => {
    await next();
    c.header("X-Frame-Options", "DENY");
    c.header("X-Content-Type-Options", "nosniff");
    c.header("Referrer-Policy", "no-referrer");
    c.header(
      "Content-Security-Policy",
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'",
    );
  });

  app.get("/healthz", (c) =>
    c.json({
      ok: true,
      passkeys: options.store.listPasskeys().length,
      items: options.store.listItems().length,
    }),
  );

  app.get("/assets/vault-client.js", (c) =>
    c.body(options.clientJsOverride ?? getVaultClientJs(), 200, {
      "content-type": "application/javascript; charset=utf-8",
      "cache-control": "no-store",
    }),
  );

  app.post("/api/sync", async (c) => {
    const auth = c.req.header("authorization") ?? "";
    if (!auth.startsWith("Bearer ")) {
      return c.json({ ok: false, error: "Missing Bearer sync token" }, 401);
    }
    const tokenId = options.store.verifySyncToken(auth.slice("Bearer ".length));
    if (tokenId === null) {
      return c.json({ ok: false, error: "Invalid or revoked sync token" }, 401);
    }
    try {
      const payload = SyncPayloadSchema.parse(await c.req.json());
      const res = options.store.upsertSyncedItems(
        payload.items,
        payload.forcePrune,
      );
      return c.json({ ok: true, ...res });
    } catch (error) {
      return sendVaultError(c, error);
    }
  });

  app.use("*", async (c, next) => {
    if (requireTailscale) {
      const login = (c.req.header("tailscale-user-login") ?? "")
        .trim()
        .toLowerCase();
      if (login !== options.webauthn.operatorLogin.toLowerCase()) {
        return c.json(
          { ok: false, error: "Tailscale operator identity required" },
          403,
        );
      }
    }
    const method = c.req.method.toUpperCase();
    if (method !== "GET" && method !== "HEAD" && method !== "OPTIONS") {
      const origin = c.req.header("origin") ?? "";
      const fetchSite = (c.req.header("sec-fetch-site") ?? "").toLowerCase();
      const badSite = fetchSite.length > 0 && fetchSite !== "same-origin";
      if (badSite || origin !== options.webauthn.expectedOrigin) {
        return c.json(
          { ok: false, error: "Cross-origin state mutation blocked" },
          403,
        );
      }
    }
    return next();
  });

  const isAdminUnlocked = (c: Context): boolean =>
    options.store.verifyOperatorSession(readCookie(c.req.raw, OP_COOKIE_NAME));
  const requireAdmin = (c: Context): Response | null =>
    isAdminUnlocked(c)
      ? null
      : c.json({ ok: false, error: "Passkey admin unlock required" }, 401);

  registerHtmlRoutes({
    app,
    store: options.store,
    isAdminUnlocked,
    irisUrl: options.irisUrl,
  });
  registerApproveRoutes(app, options.store, options.webauthn);
  registerAdminAndPasskeyRoutes({
    app,
    store: options.store,
    webauthn: options.webauthn,
    requireAdmin,
  });

  return app;
}
