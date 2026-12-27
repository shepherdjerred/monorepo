import { z } from "zod";
import { spawnCapture } from "#lib/spawn-capture.ts";

export const FINANCES_AUTOMATION_VAULT = "Finances-Automation" as const;
export const FINANCE_EXIT_CODES = { ok: 0, error: 2 } as const;
export const DEFAULT_FINANCE_URL = "https://finance.tailnet-1a49.ts.net";

const ProviderIdSchema = z.enum([
  "simplefin",
  "snaptrade",
  "teller",
  "costco",
  "fidelity",
  "robinhood",
  "usaa",
  "nordstrom",
  "synchrony",
  "capone",
  "citi",
  "audi",
  "edfinancial",
]);
export type FinanceProviderId = z.infer<typeof ProviderIdSchema>;
type FetchFn = (
  i: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;
type OpRunner = (
  args: readonly string[],
  opts?: { readonly stdin?: string },
) => Promise<{
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}>;
type DateRange = { earliest: string | null; latest: string | null };

const FORBIDDEN_KEY_RE =
  /(?:^|[_-])(?:password|passwd|pwd|totp|otp[_-]?secret|mfa[_-]?seed|okta|work[_-]?sso|sso[_-]?cookie)(?:$|[_-])/iu;
const FORBIDDEN_SUMMARY: readonly string[] = [
  "raw bank passwords",
  "TOTP/MFA seeds",
  "work Okta/SSO credentials",
];

type Mode = "oauth" | "cookie" | "access_url" | "user_secret" | "access_token";
type CredClass =
  | "class0_readonly_token"
  | "class1_oauth_refresh"
  | "class2_session_cookie";

const MODES: Record<Mode, readonly [string, CredClass, string]> = {
  access_url: ["access_url", "class0_readonly_token", "access-url"],
  user_secret: ["user_secret", "class0_readonly_token", "user-secret"],
  access_token: ["access_token", "class0_readonly_token", "access-token"],
  oauth: ["refresh_token", "class1_oauth_refresh", "oauth-refresh"],
  cookie: ["session_bundle", "class2_session_cookie", "session-bundle"],
};

function mk(id: FinanceProviderId, spec: string, mode: Mode) {
  const [name = "", host = ""] = spec.split("|");
  const [fieldLabel, credentialClass, slug] = MODES[mode];
  const isTok = credentialClass === "class0_readonly_token";
  const instructions: readonly string[] = isTok
    ? [
        `Generate a read-only ${name} ${fieldLabel} in your account portal.`,
        `Store ONLY the read-only ${fieldLabel} in ${FINANCES_AUTOMATION_VAULT}; never enter bank passwords or TOTP seeds.`,
      ]
    : [
        "Complete interactive MFA login on your personal MacBook browser.",
        `Provide ONLY the ${mode === "oauth" ? "OAuth refresh token" : "short-lived session cookie bundle"}; never enter your ${name} password or MFA/TOTP seed.`,
      ];
  return {
    id,
    displayName: name,
    credentialClass,
    vault: FINANCES_AUTOMATION_VAULT,
    itemTitle: `finance-${id}-${slug}`,
    fieldLabel,
    loginUrl: `https://${host}`,
    requiresLocalBrowser: !isTok,
    instructions,
    forbiddenCredentials: FORBIDDEN_SUMMARY,
  };
}
export type FinanceProviderSpec = ReturnType<typeof mk>;

const oa = (id: FinanceProviderId, spec: string) => mk(id, spec, "oauth");
const ck = (id: FinanceProviderId, spec: string) => mk(id, spec, "cookie");

export const FINANCE_PROVIDERS: Readonly<
  Record<FinanceProviderId, FinanceProviderSpec>
> = {
  simplefin: mk(
    "simplefin",
    "SimpleFIN Bridge|beta-bridge.simplefin.org/my-account",
    "access_url",
  ),
  snaptrade: mk("snaptrade", "SnapTrade|app.snaptrade.com/", "user_secret"),
  teller: mk("teller", "Teller|teller.io/", "access_token"),
  fidelity: oa(
    "fidelity",
    "Fidelity|digital.fidelity.com/prgw/digital/login/full-page",
  ),
  robinhood: oa("robinhood", "Robinhood|robinhood.com/login"),
  usaa: oa("usaa", "USAA|www.usaa.com/my/logon"),
  capone: oa("capone", "Capital One|verified.capitalone.com/auth/signin"),
  citi: oa("citi", "Citi|online.citi.com/US/login.do"),
  costco: ck("costco", "Costco|www.costco.com/LogonForm"),
  nordstrom: ck("nordstrom", "Nordstrom|www.nordstromcard.com/login"),
  synchrony: ck("synchrony", "Synchrony|www.mysynchrony.com/mysyf/home.html"),
  audi: ck("audi", "Audi Financial Services|www.audifs.com/"),
  edfinancial: ck("edfinancial", "Edfinancial|edfinancial.studentaid.gov/"),
};

export const listFinanceProviders = (): readonly FinanceProviderSpec[] =>
  Object.values(FINANCE_PROVIDERS);

export function getFinanceProvider(
  id: string | undefined,
): FinanceProviderSpec | undefined {
  if (id === undefined) return undefined;
  const parsed = ProviderIdSchema.safeParse(id.trim().toLowerCase());
  return parsed.success ? FINANCE_PROVIDERS[parsed.data] : undefined;
}

export const isForbiddenCredentialKey = (key: string): boolean =>
  FORBIDDEN_KEY_RE.test(key.trim());

export function assertVaultIsolation(t: {
  readonly id: string;
  readonly vault: string;
  readonly fieldLabel: string;
}): void {
  if (t.vault !== FINANCES_AUTOMATION_VAULT)
    throw new Error(
      `Vault isolation violation: provider '${t.id}' must target '${FINANCES_AUTOMATION_VAULT}', got '${t.vault}'.`,
    );
  if (isForbiddenCredentialKey(t.fieldLabel))
    throw new Error(
      `Credential policy violation: provider '${t.id}' declares forbidden field '${t.fieldLabel}'.`,
    );
}

export function assertSafeCredentialPayload(raw: string): void {
  const s = raw.trim();
  if (s.length === 0) throw new Error("Credential payload cannot be empty.");
  if (/^otpauth:\/\//iu.test(s))
    throw new Error(
      "Refusing credential payload: TOTP/MFA seeds (otpauth://) are forbidden.",
    );
  if (/okta\.com|oktapreview\.com/iu.test(s))
    throw new Error(
      "Refusing credential payload: work Okta/SSO credentials are forbidden.",
    );
  if (!s.startsWith("{")) return;
  let obj: unknown;
  try {
    obj = JSON.parse(s);
  } catch {
    return;
  }
  if (typeof obj !== "object" || obj === null || Array.isArray(obj)) return;
  const bad = Object.keys(obj).find((k) => isForbiddenCredentialKey(k));
  if (bad !== undefined)
    throw new Error(
      `Refusing credential payload: forbidden field '${bad}' is not allowed in ${FINANCES_AUTOMATION_VAULT}.`,
    );
}

export function redactSecrets(
  text: string,
  secretValues: readonly string[] = [],
): string {
  let out = text;
  for (const s of secretValues)
    if (s.length > 0) out = out.split(s).join("[REDACTED]");
  return out
    .replaceAll(/(Bearer\s+)[^\s"']+/giu, "$1[REDACTED]")
    .replaceAll(
      /((?:access_token|refresh_token|session_bundle|user_secret|access_url|password|cookie|authorization|token)\s*[:=]\s*)[^\s"',;]+/giu,
      "$1[REDACTED]",
    );
}

const normalizeFinanceUrl = (url: string | undefined): string => {
  const u = new URL((url ?? DEFAULT_FINANCE_URL).trim());
  return u.origin + u.pathname.replace(/\/+$/u, "");
};

const defaultRunOp: OpRunner = async (args, opts) => {
  if (opts?.stdin === undefined) return spawnCapture(["op", ...args]);
  const proc = Bun.spawn(["op", ...args], {
    stdin: new Blob([opts.stdin]),
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  const [stdout, stderr] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  return { exitCode: await proc.exited, stdout, stderr };
};

const opField = (id: string, type: string, value: string) => ({
  id,
  label: id,
  type,
  value,
});

async function persistToVault(
  spec: FinanceProviderSpec,
  secret: string,
  runOp: OpRunner,
): Promise<"updated" | "created"> {
  assertVaultIsolation(spec);
  assertSafeCredentialPayload(secret);
  const v = ["--vault", FINANCES_AUTOMATION_VAULT];
  const getArgs = ["item", "get", spec.itemTitle, ...v, "--format", "json"];
  const probe = await runOp(getArgs);
  const isUpdate = probe.exitCode === 0;
  const fields = [
    opField(spec.fieldLabel, "CONCEALED", secret),
    opField("provider", "STRING", spec.id),
    opField("credential_class", "STRING", spec.credentialClass),
  ];
  const stdin = JSON.stringify({
    title: spec.itemTitle,
    category: "API_CREDENTIAL",
    fields,
  });
  const opArgs = isUpdate
    ? ["item", "edit", spec.itemTitle, ...v]
    : ["item", "create", ...v, "-"];
  const res = await runOp(opArgs, { stdin });
  if (res.exitCode !== 0)
    throw new Error(
      `op item ${isUpdate ? "edit" : "create"} failed (exit ${String(res.exitCode)}): ${redactSecrets(res.stderr.trim(), [secret])}`,
    );
  return isUpdate ? "updated" : "created";
}

const defaultReadFile = async (p: string): Promise<string> => {
  const f = Bun.file(p);
  if (!(await f.exists())) throw new Error(`File not found: ${p}`);
  return f.text();
};

const ImportRespSchema = z.object({ status: z.string().optional() });
type ImportResp = z.infer<typeof ImportRespSchema>;

async function postMonarch(
  url: string | undefined,
  transactionsCsv: string,
  balancesCsv: string | undefined,
  fetchFn: FetchFn,
): Promise<ImportResp | undefined> {
  const res = await fetchFn(`${normalizeFinanceUrl(url)}/api/import/monarch`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify(
      balancesCsv === undefined
        ? { transactionsCsv }
        : { transactionsCsv, balancesCsv },
    ),
  });
  if (!res.ok)
    throw new Error(
      `finance Monarch import failed with HTTP ${String(res.status)} ${res.statusText}.`,
    );
  try {
    const parsed = ImportRespSchema.safeParse(await res.json());
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

type CsvState = {
  records: string[][];
  row: string[];
  field: string;
  q: boolean;
};

function commitRow(s: CsvState): void {
  s.row.push(s.field);
  s.field = "";
  if (s.row.some((c) => c.trim().length > 0)) s.records.push(s.row);
  s.row = [];
}

function stepCsv(text: string, i: number, s: CsvState): number {
  const ch = text[i];
  if (ch === undefined) return i;
  if (s.q) {
    if (ch === '"' && text[i + 1] === '"') {
      s.field += '"';
      return i + 1;
    }
    if (ch === '"') s.q = false;
    else s.field += ch;
    return i;
  }
  switch (ch) {
    case '"':
      s.q = true;
      return i;
    case ",":
      s.row.push(s.field);
      s.field = "";
      return i;
    case "\r":
    case "\n":
      commitRow(s);
      return ch === "\r" && text[i + 1] === "\n" ? i + 1 : i;
    default:
      s.field += ch;
      return i;
  }
}

type CsvCtx = {
  cols: readonly [number, number, number];
  label: string;
  amt: string;
  accounts: Set<string>;
  range: DateRange;
};

function checkCsvRow(
  rec: readonly string[],
  rowNum: string,
  ctx: CsvCtx,
): void {
  const date = (rec[ctx.cols[0]] ?? "").trim();
  const account = (rec[ctx.cols[1]] ?? "").trim();
  const value = (rec[ctx.cols[2]] ?? "").trim();
  const prefix = `${ctx.label} CSV row ${rowNum}`;
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(date))
    throw new Error(`${prefix} has an invalid Date (expected YYYY-MM-DD).`);
  if (account.length === 0)
    throw new Error(`${prefix} is missing an Account name.`);
  if (!/^-?\$?[\d,]+(?:\.\d+)?$/u.test(value))
    throw new Error(`${prefix} has an invalid ${ctx.amt}.`);
  ctx.accounts.add(account);
  if (ctx.range.earliest === null || date < ctx.range.earliest)
    ctx.range.earliest = date;
  if (ctx.range.latest === null || date > ctx.range.latest)
    ctx.range.latest = date;
}

function validateCsvTable(
  spec: { csv: string; cols: readonly string[]; label: string; amt: string },
  accounts: Set<string>,
  range: DateRange,
): number {
  const text = spec.csv.replace(/^\u{FEFF}/u, "");
  const s: CsvState = { records: [], row: [], field: "", q: false };
  for (let i = 0; i < text.length; i += 1) i = stepCsv(text, i, s);
  if (s.field.length > 0 || s.row.length > 0) commitRow(s);
  const headers = (s.records[0] ?? []).map((h) => h.trim());
  const missing = spec.cols.filter((h) => !headers.includes(h));
  if (missing.length > 0)
    throw new Error(
      `${spec.label} CSV is missing required columns: ${missing.join(", ")}`,
    );
  const ctx: CsvCtx = {
    cols: [
      headers.indexOf("Date"),
      headers.indexOf("Account"),
      headers.indexOf(spec.amt),
    ],
    label: spec.label,
    amt: spec.amt,
    accounts,
    range,
  };
  for (const [idx, rec] of s.records.slice(1).entries())
    checkCsvRow(rec, String(idx + 2), ctx);
  return Math.max(0, s.records.length - 1);
}

export const financeIo = {
  normalizeFinanceUrl,
  defaultRunOp,
  persistToVault,
  defaultReadFile,
  postMonarch,
  validateCsvTable,
};
