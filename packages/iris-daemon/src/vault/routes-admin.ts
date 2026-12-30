import type { Context, Hono } from "hono";
import { z } from "zod";
import { type VaultStore, VaultStoreError } from "./store.ts";
import { VaultItemPolicySchema } from "./types.ts";
import {
  AuthenticationResponseJsonSchema,
  beginPasskeyAssertion,
  beginPasskeyRegistration,
  finishPasskeyAssertion,
  finishPasskeyRegistration,
  RegistrationResponseJsonSchema,
  type WebAuthnConfig,
} from "./webauthn.ts";

export const OP_COOKIE_NAME = "iris_vault_op";

const RegisterOptionsBodySchema = z.object({
  bootstrapToken: z.string().optional(),
});

const RegisterVerifyBodySchema = z.object({
  challengeId: z.string().min(1),
  label: z.string().max(120).default("Passkey"),
  bootstrapToken: z.string().optional(),
  response: RegistrationResponseJsonSchema,
});

const AdminVerifySchema = z.object({
  challengeId: z.string().min(1),
  response: AuthenticationResponseJsonSchema,
});

const ERROR_STATUS_MAP: Readonly<
  Record<number, 400 | 401 | 403 | 404 | 409 | 412>
> = {
  400: 400,
  401: 401,
  403: 403,
  404: 404,
  409: 409,
  412: 412,
};

export function sendVaultError(c: Context, error: unknown): Response {
  if (error instanceof VaultStoreError) {
    const status = ERROR_STATUS_MAP[error.status] ?? 400;
    return c.json({ ok: false, error: error.message }, status);
  }
  return c.json(
    {
      ok: false,
      error: error instanceof Error ? error.message : "Request failed",
    },
    400,
  );
}

export function setOperatorCookie(c: Context, sessionToken: string): void {
  c.header(
    "Set-Cookie",
    `${OP_COOKIE_NAME}=${encodeURIComponent(sessionToken)}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=600`,
  );
}

export function registerAdminAndPasskeyRoutes(params: {
  readonly app: Hono;
  readonly store: VaultStore;
  readonly webauthn: WebAuthnConfig;
  readonly requireAdmin: (c: Context) => Response | null;
}): void {
  const { app, store, webauthn, requireAdmin } = params;

  app.post("/api/passkeys/register/options", async (c) => {
    try {
      const body = RegisterOptionsBodySchema.parse(await c.req.json());
      if (store.listPasskeys().length > 0) {
        const denied = requireAdmin(c);
        if (denied !== null) return denied;
      } else if (
        body.bootstrapToken === undefined ||
        !store.verifyBootstrapToken(body.bootstrapToken)
      ) {
        return c.json(
          {
            ok: false,
            error: "Valid one-time bootstrap token required for first passkey",
          },
          403,
        );
      }
      const res = await beginPasskeyRegistration(store, webauthn);
      return c.json({ ok: true, ...res });
    } catch (error) {
      return sendVaultError(c, error);
    }
  });

  app.post("/api/passkeys/register/verify", async (c) => {
    try {
      const body = RegisterVerifyBodySchema.parse(await c.req.json());
      const hasPasskeys = store.listPasskeys().length > 0;
      if (hasPasskeys) {
        const denied = requireAdmin(c);
        if (denied !== null) return denied;
      } else if (
        body.bootstrapToken === undefined ||
        !store.verifyBootstrapToken(body.bootstrapToken)
      ) {
        return c.json({ ok: false, error: "Invalid bootstrap token" }, 403);
      }
      const verified = await finishPasskeyRegistration({
        store,
        cfg: webauthn,
        challengeId: body.challengeId,
        label: body.label,
        response: body.response,
      });
      if (!hasPasskeys && body.bootstrapToken !== undefined) {
        store.consumeBootstrapToken(body.bootstrapToken);
      }
      setOperatorCookie(c, store.createOperatorSession());
      return c.json({ ok: true, credentialId: verified.credentialId });
    } catch (error) {
      return sendVaultError(c, error);
    }
  });

  app.post("/api/admin/auth/options", async (c) => {
    try {
      const res = await beginPasskeyAssertion({
        store,
        cfg: webauthn,
        purpose: "admin",
      });
      return c.json({ ok: true, ...res });
    } catch (error) {
      return sendVaultError(c, error);
    }
  });

  app.post("/api/admin/auth/verify", async (c) => {
    try {
      const body = AdminVerifySchema.parse(await c.req.json());
      await finishPasskeyAssertion({
        store,
        cfg: webauthn,
        challengeId: body.challengeId,
        expectedPurpose: "admin",
        response: body.response,
      });
      setOperatorCookie(c, store.createOperatorSession());
      return c.json({ ok: true });
    } catch (error) {
      return sendVaultError(c, error);
    }
  });

  app.post("/api/items/:id/policy", async (c) => {
    const denied = requireAdmin(c);
    if (denied !== null) return denied;
    try {
      const body = z
        .object({ policy: VaultItemPolicySchema })
        .parse(await c.req.json());
      store.setItemPolicy(c.req.param("id"), body.policy);
      return c.json({ ok: true });
    } catch (error) {
      return sendVaultError(c, error);
    }
  });

  app.delete("/api/grants/:id", (c) => {
    const denied = requireAdmin(c);
    if (denied !== null) return denied;
    store.revokeDomainGrant(c.req.param("id"));
    return c.json({ ok: true });
  });

  app.post("/api/sync-tokens", async (c) => {
    const denied = requireAdmin(c);
    if (denied !== null) return denied;
    try {
      const body = z
        .object({ label: z.string().max(120).default("MacBook") })
        .parse(await c.req.json());
      const created = store.createSyncToken(body.label);
      return c.json({ ok: true, id: created.id, token: created.token });
    } catch (error) {
      return sendVaultError(c, error);
    }
  });

  app.delete("/api/sync-tokens/:id", (c) => {
    const denied = requireAdmin(c);
    if (denied !== null) return denied;
    store.revokeSyncToken(c.req.param("id"));
    return c.json({ ok: true });
  });

  app.delete("/api/passkeys/:id", (c) => {
    const denied = requireAdmin(c);
    if (denied !== null) return denied;
    try {
      store.deletePasskey(c.req.param("id"));
      return c.json({ ok: true });
    } catch (error) {
      return sendVaultError(c, error);
    }
  });
}
