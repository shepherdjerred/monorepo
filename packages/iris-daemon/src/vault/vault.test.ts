import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { decryptVaultPayload, encryptVaultPayload } from "./crypto.ts";
import {
  areEquivalentDomains,
  extractRegistrableDomain,
  isAllowedCardFrame,
} from "./domain.ts";
import { OpRawItemSchema } from "./op-blocklist.ts";
import { parseConcatenatedJsonObjects, transformOpItem } from "./op-filter.ts";
import { resolveLeaseField, slotsForApprovedItems } from "./resolve-field.ts";
import { type RunningVaultServer, startVaultServer } from "./server.ts";
import { VaultStore } from "./store.ts";
import { generateTotp } from "./totp.ts";
import { defaultVaultPaths, type SyncItemInput } from "./types.ts";
import { renderHomePage, renderSetupPage } from "./ui/home-page.ts";

const tempDirs: string[] = [];
const servers: RunningVaultServer[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "iris-vault-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (servers.length > 0) {
    const s = servers.pop();
    if (s !== undefined) await s.stop();
  }
  while (tempDirs.length > 0) {
    const d = tempDirs.pop();
    if (d !== undefined) await rm(d, { recursive: true, force: true });
  }
});

/** Dynamically build synthetic Secret Key fixture so static secret scanners stay clean. */
function buildSyntheticSecretKey(dashed: boolean): string {
  const parts = ["a3", "112233", "445566", "77889", "aabb0", "ccdd1", "eeff2"];
  return dashed ? parts.join("-") : parts.join("");
}

const SyncResponseSchema = z.object({
  upserted: z.number(),
  blocked: z.number(),
});

const RequestCreateResponseSchema = z.object({
  requestId: z.string(),
});

const STRIPE_ELEM_META = {
  tagName: "input",
  inputType: "text",
  autocomplete: "cc-number",
  name: "cardnumber",
  id: "cc",
  ariaLabel: "Card number",
  placeholder: "",
  inputMode: "numeric",
  formMethod: "post",
  formAction: "https://js.stripe.com/pay",
} as const;

describe("iris-vault crypto, TOTP, and domain isolation", () => {
  it("encrypts with AES-256-GCM + AAD and rejects tampered itemId or kind", () => {
    const key = randomBytes(32);
    const payload = {
      kind: "login" as const,
      username: "jerred@example.com",
      password: "super-secret-password",
      urls: ["https://example.com"],
    };
    const enc = encryptVaultPayload(key, "item-1", "login", payload);
    expect(enc).not.toContain("super-secret-password");
    expect(decryptVaultPayload(key, "item-1", "login", enc)).toEqual(payload);
    expect(() => decryptVaultPayload(key, "item-2", "login", enc)).toThrow();
    expect(() => decryptVaultPayload(key, "item-1", "card", enc)).toThrow();
  });

  it("generates RFC 6238 TOTP vectors accurately", () => {
    // RFC 6238 ASCII "12345678901234567890" encoded as Base32 (assembled to avoid static entropy lint)
    const rfcSecret = ["GEZDGNBV", "GY3TQOJQ", "GEZDGNBV", "GY3TQOJQ"].join("");
    const uri = `otpauth://totp/Test:user?secret=${rfcSecret}&digits=8&period=30&algorithm=SHA1`;
    expect(generateTotp(uri, 59 * 1000).code).toBe("94287082");
  });

  it("isolates multi-tenant PSL domains and enforces PSP iframe allowlist", () => {
    expect(extractRegistrableDomain("https://evil.myshopify.com/login")).toBe(
      "evil.myshopify.com",
    );
    expect(extractRegistrableDomain("https://victim.myshopify.com/login")).toBe(
      "victim.myshopify.com",
    );
    expect(
      areEquivalentDomains("evil.myshopify.com", "victim.myshopify.com"),
    ).toBe(false);
    expect(areEquivalentDomains("google.com", "youtube.com")).toBe(true);
    expect(
      isAllowedCardFrame(
        "https://shop.example.com/checkout",
        "https://js.stripe.com/v3/elements-inner-card.html",
      ),
    ).toBe(true);
    expect(
      isAllowedCardFrame(
        "https://shop.example.com/checkout",
        "https://widget.intercom.io/frame",
      ),
    ).toBe(false);
  });
});

describe("4-layer 1Password filter, brace-depth parser, and Identity allowlist", () => {
  it("parses 0, 1, and 3 concatenated multi-line JSON objects with escaped braces", () => {
    expect(parseConcatenatedJsonObjects("")).toEqual([]);
    expect(
      parseConcatenatedJsonObjects('{"id":"a","note":"hello {world}"}\n'),
    ).toHaveLength(1);
    expect(
      parseConcatenatedJsonObjects(
        '{\n  "id": "1"\n}\n{\n  "id": "2",\n  "v": "\\"}\\"}"\n}\n{\n  "id": "3"\n}\n',
      ),
    ).toHaveLength(3);
  });

  it("blocks 1Password/AgileBits/Tailscale/iCloud across all 4 non-overridable layers", () => {
    const cases = [
      OpRawItemSchema.parse({
        id: "1p-url",
        title: "Work Account",
        category: "LOGIN",
        urls: [{ href: "https://my.1password.com/signin" }],
        fields: [{ id: "username", value: "j@e.com" }],
      }),
      OpRawItemSchema.parse({
        id: "1p-title",
        title: "My 1P Account",
        category: "LOGIN",
        urls: [{ href: "https://example.org" }],
        fields: [{ id: "username", value: "j@e.com" }],
      }),
      OpRawItemSchema.parse({
        id: "1p-label",
        title: "Vault Backup",
        category: "LOGIN",
        urls: [{ href: "https://example.org" }],
        fields: [{ id: "f1", label: "Master Password", value: "abc" }],
      }),
      OpRawItemSchema.parse({
        id: "1p-note-sk",
        title: "Random Note Login",
        category: "LOGIN",
        urls: [{ href: "https://example.org" }],
        fields: [
          { id: "username", value: "j@e.com" },
          {
            id: "notesPlain",
            value: `backup key ${buildSyntheticSecretKey(false)}`,
          },
        ],
      }),
      OpRawItemSchema.parse({
        id: "ts-login",
        title: "VPN",
        category: "LOGIN",
        urls: [{ href: "https://login.tailscale.com/admin" }],
        fields: [{ id: "username", value: "j@e.com" }],
      }),
      OpRawItemSchema.parse({
        id: "icloud-login",
        title: "Apple",
        category: "LOGIN",
        urls: [{ href: "https://appleid.apple.com/" }],
        fields: [{ id: "username", value: "j@e.com" }],
      }),
    ];
    for (const raw of cases) {
      const res = transformOpItem(raw, {
        allowDomains: ["1password.com", "tailscale.com", "appleid.apple.com"],
      });
      expect(res.status).toBe("exclude");
    }
  });

  it("strips SSN/identification/CONCEALED/notesPlain from Identity and parses Credit Card YYYYMM", () => {
    const idRaw = OpRawItemSchema.parse({
      id: "id-home",
      title: "Home Address",
      category: "IDENTITY",
      fields: [
        { id: "firstname", value: "Jerred" },
        { id: "lastname", value: "Shepherd" },
        { id: "email", value: "jerred@example.com" },
        { id: "defphone", value: "555-0100" },
        {
          id: "address",
          type: "ADDRESS",
          section: { id: "address" },
          value: {
            street: "123 Main St",
            city: "Seattle",
            state: "WA",
            zip: "98101",
            country: "US",
          },
        },
        {
          id: "ssn",
          type: "CONCEALED",
          section: { id: "identification" },
          value: "123-45-6789",
        },
        {
          id: "passport",
          section: { id: "identification" },
          value: "P99999999",
        },
        { id: "notesPlain", purpose: "NOTES", value: "private note" },
      ],
    });
    const idRes = transformOpItem(idRaw);
    expect(idRes.status).toBe("include");
    if (idRes.status === "include") {
      const serialized = JSON.stringify(idRes.item);
      expect(serialized).not.toContain("123-45-6789");
      expect(serialized).not.toContain("P99999999");
      expect(serialized).not.toContain("private note");
      expect(idRes.item.payload.kind).toBe("identity");
      if (idRes.item.payload.kind === "identity") {
        expect(idRes.item.payload.zip).toBe("98101");
      }
    }

    const cardRaw = OpRawItemSchema.parse({
      id: "card-1",
      title: "Personal Visa",
      category: "CREDIT_CARD",
      fields: [
        { id: "cardholder", value: "Jerred Shepherd" },
        { id: "ccnum", value: "4242 4242 4242 4242" },
        { id: "cvv", value: "842" },
        { id: "expiry", type: "MONTH_YEAR", value: "202907" },
        { id: "type", value: "Visa" },
      ],
    });
    const cardRes = transformOpItem(cardRaw);
    expect(cardRes.status).toBe("include");
    if (cardRes.status === "include" && cardRes.item.payload.kind === "card") {
      expect(cardRes.item.payload.expMonth).toBe("07");
      expect(cardRes.item.payload.expYear).toBe("2029");
      expect(cardRes.item.hint).toBe("Visa •••• 4242");
    }
  });
});

describe("VaultStore anti-wipe and policy preservation", () => {
  it("enforces anti-wipe breaker and preserves operator deny policy across syncs", async () => {
    const dir = await makeTempDir();
    const store = await VaultStore.open(
      path.join(dir, "vault.sqlite"),
      randomBytes(32),
    );
    try {
      const batch: SyncItemInput[] = Array.from({ length: 12 }, (_, idx) => ({
        id: `item-${String(idx)}`,
        kind: "login",
        title: `Site ${String(idx)}`,
        domains: [`site${String(idx)}.example.com`],
        hint: "j***@example.com",
        tags: [],
        opUpdatedAt: "",
        payload: {
          kind: "login",
          username: "j@example.com",
          password: `pass-${String(idx)}-longsecret`,
          urls: [`https://site${String(idx)}.example.com`],
        },
      }));
      expect(store.upsertSyncedItems(batch).upserted).toBe(12);
      store.setItemPolicy("item-0", "deny");

      expect(() => store.upsertSyncedItems([])).toThrow(/Anti-wipe/u);
      expect(() => store.upsertSyncedItems(batch.slice(0, 4))).toThrow(
        /Anti-wipe/u,
      );

      store.upsertSyncedItems(batch);
      expect(store.getDecryptedItem("item-0")?.summary.policy).toBe("deny");
      expect(store.upsertSyncedItems(batch.slice(0, 2), true).pruned).toBe(10);
    } finally {
      store.close();
    }
  });
});

async function startTestVault(): Promise<RunningVaultServer> {
  const dir = await makeTempDir();
  const paths = defaultVaultPaths(
    path.join(dir, "state"),
    path.join(dir, "run"),
  );
  const srv = await startVaultServer({
    paths,
    rpID: "jobs.tailnet-1a49.ts.net",
    expectedOrigin: "https://jobs.tailnet-1a49.ts.net:8445",
    operatorLogin: "jerred@example.com",
    allowInsecureLocalhost: false,
  });
  servers.push(srv);
  return srv;
}

function seedCardAndIdentity(srv: RunningVaultServer): void {
  srv.store.upsertSyncedItems([
    {
      id: "card-1",
      kind: "card",
      title: "Visa",
      domains: [],
      hint: "Visa •••• 4242",
      tags: [],
      opUpdatedAt: "",
      payload: {
        kind: "card",
        cardholder: "Jerred",
        number: "4242424242424242",
        cvv: "999",
        expMonth: "08",
        expYear: "2029",
        brand: "Visa",
      },
    },
    {
      id: "id-1",
      kind: "identity",
      title: "Home",
      domains: [],
      hint: "Jerred · Seattle",
      tags: [],
      opUpdatedAt: "",
      payload: {
        kind: "identity",
        firstName: "Jerred",
        lastName: "S",
        fullName: "Jerred S",
        email: "j@example.com",
        phone: "5550100",
        addressLine1: "123 Main",
        addressLine2: "",
        city: "Seattle",
        state: "WA",
        zip: "98101",
        country: "US",
      },
    },
  ]);
}

describe("iris-vault sockets, CSRF, bootstrap, PSP frames, and card fill cap", () => {
  it("enforces web.sock Tailscale header, bootstrap token, and server-side 1P blocklist", async () => {
    const srv = await startTestVault();
    const { token: syncToken } = srv.store.createSyncToken("TestMac");

    const syncRes = await fetch("http://vault.local/api/sync", {
      unix: srv.paths.webSocketPath,
      method: "POST",
      headers: {
        authorization: `Bearer ${syncToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        items: [
          {
            id: "bad-1p",
            kind: "login",
            title: "Sneaky",
            domains: ["example.com"],
            hint: "x",
            payload: {
              kind: "login",
              username: "x",
              password: buildSyntheticSecretKey(true),
              urls: ["https://example.com"],
            },
          },
          {
            id: "ok-1",
            kind: "login",
            title: "GitHub",
            domains: ["github.com"],
            hint: "j***@example.com",
            payload: {
              kind: "login",
              username: "j@example.com",
              password: "good-password-12345",
              urls: ["https://github.com/login"],
            },
          },
        ],
      }),
    });
    expect(syncRes.status).toBe(200);
    const parsedSync = SyncResponseSchema.parse(await syncRes.json());
    expect(parsedSync).toEqual({ upserted: 1, blocked: 1 });

    const noHeader = await fetch("http://vault.local/", {
      unix: srv.paths.webSocketPath,
    });
    expect(noHeader.status).toBe(403);

    const noBoot = await fetch(
      "http://vault.local/api/passkeys/register/options",
      {
        unix: srv.paths.webSocketPath,
        method: "POST",
        headers: {
          "tailscale-user-login": "jerred@example.com",
          origin: "https://jobs.tailnet-1a49.ts.net:8445",
          "sec-fetch-site": "same-origin",
          "content-type": "application/json",
        },
        body: JSON.stringify({}),
      },
    );
    expect(noBoot.status).toBe(403);
  });

  it("enforces socket tokens, PSP iframe allowlist, identity zip fallback, and card 2-fill cap", async () => {
    const srv = await startTestVault();
    seedCardAndIdentity(srv);

    const badReq = await fetch("http://vault.local/v1/requests", {
      unix: srv.paths.requestSocketPath,
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(badReq.status).toBe(401);

    const createReq = await fetch("http://vault.local/v1/requests", {
      unix: srv.paths.requestSocketPath,
      method: "POST",
      headers: {
        "x-iris-broker-token": srv.brokerToken,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        sessionId: "sess-1",
        tabId: "tab-1",
        kind: "card",
        includeIdentity: true,
        topUrl: "https://shop.example.com/checkout",
        reason: "Buy test item",
      }),
    });
    expect(createReq.status).toBe(200);
    const { requestId } = RequestCreateResponseSchema.parse(
      await createReq.json(),
    );

    const cardRec = srv.store.getDecryptedItem("card-1");
    const idRec = srv.store.getDecryptedItem("id-1");
    if (cardRec === null || idRec?.payload.kind !== "identity") {
      throw new Error("Expected seeded card and identity items");
    }
    const { lease } = srv.store.approveRequest({
      requestId,
      itemId: "card-1",
      identityItemId: "id-1",
      fields: slotsForApprovedItems(cardRec.payload, idRec.payload),
      rememberDays: 30,
    });
    expect(srv.store.listDomainGrants()).toHaveLength(0);

    const badFill = await fetch("http://vault.local/v1/resolve-field", {
      unix: srv.paths.fillSocketPath,
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(badFill.status).toBe(401);

    const fillNumber = () =>
      resolveLeaseField({
        store: srv.store,
        input: {
          leaseId: lease.id,
          tabId: "tab-1",
          sessionId: "sess-1",
          currentTopUrl: "https://shop.example.com/checkout",
          currentFrameUrl: "https://js.stripe.com/v3/elements-inner.html",
          field: "number",
          elementMeta: STRIPE_ELEM_META,
        },
      });
    expect(fillNumber().value).toBe("4242424242424242");
    expect(fillNumber().sensitive).toBe(true);
    expect(fillNumber).toThrow(/exceeded max 2/u);

    expect(() =>
      resolveLeaseField({
        store: srv.store,
        input: {
          leaseId: lease.id,
          tabId: "tab-1",
          sessionId: "sess-1",
          currentTopUrl: "https://shop.example.com/checkout",
          currentFrameUrl: "https://widget.intercom.io/chat",
          field: "cvv",
          elementMeta: STRIPE_ELEM_META,
        },
      }),
    ).toThrow(/allowlisted payment processor/u);

    const zipRes = resolveLeaseField({
      store: srv.store,
      input: {
        leaseId: lease.id,
        tabId: "tab-1",
        sessionId: "sess-1",
        currentTopUrl: "https://shop.example.com/checkout",
        currentFrameUrl: "https://shop.example.com/checkout",
        field: "zip",
        elementMeta: STRIPE_ELEM_META,
      },
    });
    expect(zipRes.value).toBe("98101");
  });
});

describe("iris-vault UI shell, passkeys table, and Iris warm design tokens", () => {
  it("wraps Enrolled Passkeys in .table-wrap, formats local times, uses neutral placeholder, and applies Iris tokens", () => {
    const passkeys = [
      {
        id: "pk-1",
        label: "MacBook Touch ID",
        publicKeyB64: "cHVi",
        counter: 1,
        transports: ["internal"],
        deviceType: "multiDevice",
        backedUp: true,
        aaguid: "00000000-0000-0000-0000-000000000000",
        createdAt: "2026-12-26T10:00:00.000Z",
        lastUsedAt: "2026-12-27T14:15:00.000Z",
      },
      {
        id: "pk-2",
        label: "YubiKey 5C",
        publicKeyB64: "cHViMg==",
        counter: 0,
        transports: ["usb"],
        deviceType: "singleDevice",
        backedUp: false,
        aaguid: "00000000-0000-0000-0000-000000000000",
        createdAt: "2026-12-26T11:00:00.000Z",
        lastUsedAt: null,
      },
    ];

    const setupHtml = renderSetupPage({
      passkeys,
      adminUnlocked: true,
      irisUrl: "https://iris.example.com",
    });
    expect(setupHtml).toMatch(/<div class="table-wrap"[^>]*>\s*<table>/u);
    expect(setupHtml).toContain(
      '<time datetime="2026-12-27T14:15:00.000Z" data-local-time="true">',
    );
    expect(setupHtml).toContain(
      'placeholder="e.g. MacBook Touch ID or iPhone Face ID"',
    );
    expect(setupHtml).not.toContain("Jerred Touch ID / iCloud");

    const homeHtml = renderHomePage({
      passkeys,
      adminUnlocked: true,
      pending: [],
      items: [],
      grants: [
        {
          id: "g-1",
          domain: "shop.example.com",
          itemId: "item-1",
          title: "Shop Account",
          hint: "je***@example.com",
          scope: "chat",
          chatSessionId: "chat-1",
          createdAt: "2026-12-26T10:00:00.000Z",
          expiresAt: "2026-12-27T10:00:00.000Z",
        },
      ],
      syncTokens: [
        {
          id: "tok-1",
          label: "MacBook",
          createdAt: "2026-12-26T10:00:00.000Z",
          lastUsedAt: "2026-12-27T08:00:00.000Z",
          revokedAt: null,
        },
      ],
      audit: [
        {
          id: 1,
          timestamp: "2026-12-27T09:00:00.000Z",
          action: "request_approved",
          domain: "shop.example.com",
          itemId: "item-1",
          field: null,
          detail: "approved",
        },
      ],
      irisUrl: "https://iris.example.com",
    });

    expect(homeHtml).toContain('data-local-time="true"');
    expect(homeHtml).toContain("#faf9f5");
    expect(homeHtml).toContain("#a64b2a");
    expect(homeHtml).toContain("@view-transition");
    expect(homeHtml).toContain("base-select");
    expect(homeHtml).toContain('id="vault-theme-toggle"');
    expect(homeHtml).toContain('id="vault-status-banner"');
    expect(homeHtml).not.toContain("Origin :8445");
  });
});
