import "webauthn-polyfills";

export type JsonRecord = Record<string, unknown>;

export function asRecord(value: unknown): JsonRecord {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return {};
  }
  return Object.fromEntries(Object.entries(value));
}

export function strField(rec: JsonRecord, key: string, fallback = ""): string {
  const val = rec[key];
  return typeof val === "string" && val.length > 0 ? val : fallback;
}

export function getDomDoc(): object | null {
  const doc: unknown = Reflect.get(globalThis, "document");
  return doc !== null && typeof doc === "object" ? doc : null;
}

export function queryEl(selector: string): object | null {
  const doc = getDomDoc();
  if (doc === null) return null;
  const fn: unknown = Reflect.get(doc, "querySelector");
  if (typeof fn !== "function") return null;
  const el: unknown = Reflect.apply(fn, doc, [selector]);
  return el !== null && typeof el === "object" ? el : null;
}

export function readInputValue(selector: string): string {
  const el = queryEl(selector);
  if (el === null) return "";
  const val: unknown = Reflect.get(el, "value");
  return typeof val === "string" ? val.trim() : "";
}

export function setStatus(
  message: string,
  kind: "ok" | "err" | "info" = "info",
): void {
  const el = queryEl("#vault-status");
  if (el === null) return;
  Reflect.set(el, "textContent", message);
  const suffix = kind === "err" ? " err" : kind === "ok" ? " ok" : "";
  Reflect.set(el, "className", `status visible${suffix}`);
}

export async function postJson(
  url: string,
  body: unknown,
): Promise<{
  readonly ok: boolean;
  readonly status: number;
  readonly data: JsonRecord;
}> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  let parsed: unknown;
  try {
    parsed = await res.json();
  } catch {
    parsed = {};
  }
  return { ok: res.ok, status: res.status, data: asRecord(parsed) };
}

function getPkcCtor(): object | null {
  const ctor: unknown = Reflect.get(globalThis, "PublicKeyCredential");
  return typeof ctor === "function" ? ctor : null;
}

function getNavigatorCreds(): object | null {
  const nav: unknown = Reflect.get(globalThis, "navigator");
  if (nav === null || typeof nav !== "object") return null;
  const creds: unknown = Reflect.get(nav, "credentials");
  return creds !== null && typeof creds === "object" ? creds : null;
}

export async function readPasskeyCapabilities(): Promise<{
  readonly supported: boolean;
  readonly caps: Record<string, boolean> | null;
}> {
  const pkc = getPkcCtor();
  if (pkc === null) return { supported: false, caps: null };
  const fn: unknown = Reflect.get(pkc, "getClientCapabilities");
  if (typeof fn !== "function") return { supported: true, caps: null };
  try {
    const raw: unknown = await Promise.resolve(Reflect.apply(fn, pkc, []));
    const rec = asRecord(raw);
    const caps: Record<string, boolean> = {};
    for (const [k, v] of Object.entries(rec)) caps[k] = Boolean(v);
    return { supported: true, caps };
  } catch {
    return { supported: true, caps: null };
  }
}

export async function signalUnknownPasskey(
  rpId: string,
  credentialId: string,
): Promise<void> {
  const pkc = getPkcCtor();
  if (pkc === null || rpId.length === 0 || credentialId.length === 0) return;
  const fn: unknown = Reflect.get(pkc, "signalUnknownCredential");
  if (typeof fn !== "function") return;
  await Promise.resolve(Reflect.apply(fn, pkc, [{ rpId, credentialId }]));
}

function encodeCredentialJson(cred: unknown): JsonRecord {
  if (cred === null || typeof cred !== "object") {
    throw new Error("No credential returned");
  }
  const toJson: unknown = Reflect.get(cred, "toJSON");
  if (typeof toJson !== "function") {
    throw new TypeError(
      "Browser does not support PublicKeyCredential.toJSON()",
    );
  }
  return asRecord(Reflect.apply(toJson, cred, []));
}

export async function invokeWebAuthnCreate(rawOptions: unknown): Promise<{
  readonly encoded: JsonRecord;
  readonly rpId: string;
}> {
  const pkc = getPkcCtor();
  const creds = getNavigatorCreds();
  if (pkc === null || creds === null) {
    throw new Error("Passkeys are not supported in this browser.");
  }
  const parseFn: unknown = Reflect.get(pkc, "parseCreationOptionsFromJSON");
  const createFn: unknown = Reflect.get(creds, "create");
  if (typeof parseFn !== "function" || typeof createFn !== "function") {
    throw new TypeError("WebAuthn create APIs unavailable");
  }
  const publicKey: unknown = Reflect.apply(parseFn, pkc, [rawOptions]);
  const rpObj = asRecord(asRecord(publicKey)["rp"]);
  const rpId = strField(rpObj, "id");
  const cred: unknown = await Promise.resolve(
    Reflect.apply(createFn, creds, [{ publicKey }]),
  );
  return { encoded: encodeCredentialJson(cred), rpId };
}

export async function invokeWebAuthnGet(
  rawOptions: unknown,
  signal: AbortSignal,
): Promise<{ readonly encoded: JsonRecord; readonly rpId: string }> {
  const pkc = getPkcCtor();
  const creds = getNavigatorCreds();
  if (pkc === null || creds === null) {
    throw new Error("Passkeys are not supported in this browser.");
  }
  const parseFn: unknown = Reflect.get(pkc, "parseRequestOptionsFromJSON");
  const getFn: unknown = Reflect.get(creds, "get");
  if (typeof parseFn !== "function" || typeof getFn !== "function") {
    throw new TypeError("WebAuthn get APIs unavailable");
  }
  const publicKey: unknown = Reflect.apply(parseFn, pkc, [rawOptions]);
  const rpId = strField(asRecord(publicKey), "rpId");
  const cred: unknown = await Promise.resolve(
    Reflect.apply(getFn, creds, [{ publicKey, signal }]),
  );
  return { encoded: encodeCredentialJson(cred), rpId };
}

export function reloadPage(targetHref?: string): void {
  const loc: unknown = Reflect.get(globalThis, "location");
  if (loc === null || typeof loc !== "object") return;
  if (targetHref !== undefined) {
    const assignFn: unknown = Reflect.get(loc, "assign");
    if (typeof assignFn === "function") {
      Reflect.apply(assignFn, loc, [targetHref]);
    }
    return;
  }
  const reloadFn: unknown = Reflect.get(loc, "reload");
  if (typeof reloadFn === "function") Reflect.apply(reloadFn, loc, []);
}
