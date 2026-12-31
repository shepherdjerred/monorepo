import path from "node:path";
import { parseArgs } from "node:util";
import { z } from "zod";
import { handleAccountCommand } from "./account.ts";

export const FINANCES_AUTOMATION_VAULT = "Finances-Automation" as const;
export const FINANCE_EXIT_CODES = { ok: 0, error: 2 } as const;
export const DEFAULT_FINANCE_URL = "https://finance.tailnet-1a49.ts.net";
type Out = (l: string) => void;
type DateRange = { earliest: string | null; latest: string | null };
type OpRes = { exitCode: number; stdout: string; stderr: string };
type OpRunner = (
  a: readonly string[],
  o?: { stdin?: string },
) => Promise<OpRes>;
type Fetch = (i: string | URL | Request, o?: RequestInit) => Promise<Response>;
type Opts = Partial<
  Record<"dryRun" | "json", boolean | undefined> &
    Record<"url" | "transactions" | "balances", string | undefined>
>;
type Deps = {
  out?: Out;
  err?: Out;
  fetchFn?: Fetch;
  readFile?: (p: string) => Promise<string>;
  runOp?: OpRunner;
  launchBrowserFlow?: (sp: FinanceProviderSpec) => Promise<void>;
  acquireCredential?: (sp: FinanceProviderSpec) => Promise<string>;
};
const FORBIDDEN_KEY_RE =
  /(?:^|[_-])(?:password|passwd|pwd|totp|otp[_-]?secret|mfa[_-]?seed|okta|work[_-]?sso|sso[_-]?cookie)(?:$|[_-])/iu;
const FORBIDDEN: readonly string[] =
  "raw bank passwords|TOTP/MFA seeds|work Okta/SSO credentials".split("|");
type Mode = "u" | "s" | "t" | "o" | "c";
const MODES: Record<Mode, readonly [string, string, string]> = {
  u: ["access_url", "class0_readonly_token", "access-url"],
  s: ["user_secret", "class0_readonly_token", "user-secret"],
  t: ["access_token", "class0_readonly_token", "access-token"],
  o: ["refresh_token", "class1_oauth_refresh", "oauth-refresh"],
  c: ["session_bundle", "class2_session_cookie", "session-bundle"],
};
function p<Id extends string>(id: Id, m: Mode, spec: string) {
  const [displayName = "", host = ""] = spec.split("|");
  const [fieldLabel, credentialClass, slug] = MODES[m];
  const tok = credentialClass === "class0_readonly_token";
  const hint = tok
    ? `Store ONLY ${fieldLabel}.`
    : `MFA; store ONLY ${fieldLabel}.`;
  const instructions: readonly string[] = [hint];
  return {
    id,
    displayName,
    credentialClass,
    vault: FINANCES_AUTOMATION_VAULT,
    itemTitle: `finance-${id}-${slug}`,
    fieldLabel,
    loginUrl: `https://${host}`,
    requiresLocalBrowser: !tok,
    instructions,
    forbiddenCredentials: FORBIDDEN,
  };
}
const oa = <Id extends string>(id: Id, spec: string) => p(id, "o", spec);
const ck = <Id extends string>(id: Id, spec: string) => p(id, "c", spec);
const SF = "SimpleFIN Bridge|beta-bridge.simplefin.org/my-account";
const FD = "Fidelity|digital.fidelity.com/prgw/digital/login/full-page";
export const FINANCE_PROVIDERS = {
  simplefin: p("simplefin", "u", SF),
  snaptrade: p("snaptrade", "s", "SnapTrade|app.snaptrade.com/"),
  teller: p("teller", "t", "Teller|teller.io/"),
  fidelity: oa("fidelity", FD),
  robinhood: oa("robinhood", "Robinhood|robinhood.com/login"),
  usaa: oa("usaa", "USAA|www.usaa.com/my/logon"),
  capone: oa("capone", "Capital One|verified.capitalone.com/auth/signin"),
  citi: oa("citi", "Citi|online.citi.com/US/login.do"),
  costco: ck("costco", "Costco|www.costco.com/LogonForm"),
  nordstrom: ck("nordstrom", "Nordstrom|www.nordstromcard.com/login"),
  synchrony: ck("synchrony", "Synchrony|www.mysynchrony.com/mysyf/home.html"),
  audi: ck("audi", "Audi Financial Services|www.audifs.com/"),
  edfinancial: ck("edfinancial", "Edfinancial|edfinancial.studentaid.gov/"),
} as const;
export type FinanceProviderId = keyof typeof FINANCE_PROVIDERS;
export type FinanceProviderSpec = (typeof FINANCE_PROVIDERS)[FinanceProviderId];
export const listFinanceProviders = (): readonly FinanceProviderSpec[] =>
  Object.values(FINANCE_PROVIDERS);
export const getFinanceProvider = (id?: string) =>
  listFinanceProviders().find((x) => x.id === id?.trim().toLowerCase());
export const isForbiddenCredentialKey = (k: string) =>
  FORBIDDEN_KEY_RE.test(k.trim());
type VaultTarget = { id: string; vault: string; fieldLabel: string };
export function assertVaultIsolation(t: VaultTarget) {
  if (t.vault !== FINANCES_AUTOMATION_VAULT)
    throw new Error(`Vault isolation violation: ${t.id}`);
  if (isForbiddenCredentialKey(t.fieldLabel))
    throw new Error(`Credential policy violation: ${t.id}`);
}
export function assertSafeCredentialPayload(raw: string): void {
  const s = raw.trim();
  if (!s) throw new Error("Empty credential payload.");
  if (/^otpauth:\/\//iu.test(s)) throw new Error("Forbidden: TOTP/MFA seeds.");
  if (/okta(?:preview)?\.com/iu.test(s))
    throw new Error("Forbidden: Okta/SSO.");
  if (!s.startsWith("{")) return;
  let o: unknown;
  try {
    o = JSON.parse(s);
  } catch {
    return;
  }
  if (typeof o !== "object" || !o || Array.isArray(o)) return;
  const bad = Object.keys(o).find((k) => isForbiddenCredentialKey(k));
  if (bad !== undefined)
    throw new Error(`Forbidden: forbidden field '${bad}'.`);
}
const KEY_RE =
  /((?:access_token|refresh_token|session_bundle|user_secret|access_url|password|cookie|authorization|token)\s*[:=]\s*)[^\s"',;]+/giu;
export function redactSecrets(text: string, secrets: readonly string[] = []) {
  let out = text;
  for (const s of secrets)
    if (s.length > 0) out = out.split(s).join("[REDACTED]");
  return out
    .replaceAll(/(Bearer\s+)[^\s"']+/giu, "$1[REDACTED]")
    .replaceAll(KEY_RE, "$1[REDACTED]");
}
const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));
const normUrl = (url?: string) => {
  const u = new URL((url ?? DEFAULT_FINANCE_URL).trim());
  return u.origin + u.pathname.replace(/\/+$/u, "");
};
const fmtOut = (json: boolean | undefined, d: unknown, ls: string[]) =>
  json === true ? JSON.stringify(d, null, 2) : ls.join("\n");
type CmdFn = (o: Out) => Promise<void>;
async function runCmd(d: Deps, fn: CmdFn, sec?: () => string | undefined) {
  try {
    await fn(d.out ?? console.log);
    return 0;
  } catch (error: unknown) {
    const s = sec?.();
    const secs = s === undefined ? [] : [s];
    (d.err ?? console.error)(`Error: ${redactSecrets(errMsg(error), secs)}`);
    return 2;
  }
}
const readS = (s: ReadableStream) => new Response(s).text();
const runOpDefault: OpRunner = async (args, opts) => {
  const stdin = opts?.stdin === undefined ? "ignore" : new Blob([opts.stdin]);
  const c = Bun.spawn(["op", ...args], {
    stdin,
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  const [stdout, stderr] = await Promise.all([
    readS(c.stdout),
    readS(c.stderr),
  ]);
  return { exitCode: await c.exited, stdout, stderr };
};
async function saveVault(sp: FinanceProviderSpec, sec: string, op: OpRunner) {
  assertVaultIsolation(sp);
  assertSafeCredentialPayload(sec);
  const v = ["--vault", FINANCES_AUTOMATION_VAULT];
  const g = await op(["item", "get", sp.itemTitle, ...v, "--format", "json"]);
  const upd = g.exitCode === 0;
  const rows = [
    [sp.fieldLabel, "CONCEALED", sec],
    ["provider", "STRING", sp.id],
    ["credential_class", "STRING", sp.credentialClass],
  ];
  const fields = rows.map(([id, type, value]) => ({
    id,
    label: id,
    type,
    value,
  }));
  const body = { title: sp.itemTitle, category: "API_CREDENTIAL", fields };
  const cmd = upd ? ["edit", sp.itemTitle, ...v] : ["create", ...v, "-"];
  const res = await op(["item", ...cmd], { stdin: JSON.stringify(body) });
  if (res.exitCode !== 0)
    throw new Error(`op failed: ${redactSecrets(res.stderr.trim(), [sec])}`);
  return upd ? "updated" : "created";
}
function resolveProvider(arg?: string) {
  const a = arg?.trim() ?? "";
  if (/okta|work[-_]?sso|sso/iu.test(a))
    throw new Error(`'${a}' is forbidden.`);
  const sp = getFinanceProvider(a);
  if (!sp) throw new Error(`invalid provider '${a}'.`);
  return sp;
}
const openLogin = async (sp: FinanceProviderSpec) => {
  if (process.platform === "darwin")
    await Bun.spawn(["open", sp.loginUrl], { windowsHide: true }).exited;
};
const readStdin = async (sp: FinanceProviderSpec) => {
  if (process.stdin.isTTY) throw new Error(`Pipe ${sp.fieldLabel} over stdin.`);
  return readS(Bun.stdin.stream());
};
export function financeAuthCommand(arg?: string, o: Opts = {}, d: Deps = {}) {
  let secret: string | undefined;
  return runCmd(
    d,
    async (out) => {
      const spec = resolveProvider(arg);
      assertVaultIsolation(spec);
      let action = "dry-run";
      if (o.dryRun !== true) {
        const open = d.launchBrowserFlow ?? openLogin;
        if (spec.requiresLocalBrowser) await open(spec);
        const raw = await (d.acquireCredential ?? readStdin)(spec);
        secret = raw.trim();
        action = await saveVault(spec, secret, d.runOp ?? runOpDefault);
      }
      const line = `${spec.displayName} (${spec.id}) | ${spec.credentialClass} | ${spec.vault}/${spec.itemTitle} | ${action}`;
      const data = { ...spec, provider: spec.id, action, secretRedacted: true };
      out(fmtOut(o.json, data, [line, ...spec.instructions]));
    },
    () => secret,
  );
}
const s = z.string();
const n = z.number();
const RowS = z.looseObject({
  name: s,
  count: n,
  status: s,
  lastSync: s,
  cls: s,
});
const ImapS = z.looseObject({ name: s, folder: s, parsed30d: n });
const TierS = z.object({ tier: s, rows: z.array(RowS) });
const DataS = z.object({
  tiers: z.array(TierS),
  imapProviders: z.array(ImapS),
  syncedCount: n,
  totalAccounts: n,
  rescuedCount: n,
});
const StatusS = z.object({ result: z.object({ data: DataS }) });
export function financeStatusCommand(opts: Opts, deps: Deps = {}) {
  return runCmd(deps, async (out) => {
    const baseUrl = normUrl(opts.url);
    const fetchFn = deps.fetchFn ?? globalThis.fetch;
    const res = await fetchFn(`${baseUrl}/trpc/sync.status`, {
      headers: { Accept: "application/json" },
    });
    if (!res.ok) throw new Error(`HTTP ${String(res.status)}`);
    const d = StatusS.parse(await res.json()).result.data;
    const cs = d.tiers.flatMap((t) =>
      t.rows.map((r) => ({ tier: t.tier, ...r, class: r.cls })),
    );
    const head = `Finance: ${baseUrl} | ${String(d.syncedCount)}/${String(d.totalAccounts)} synced | ${String(d.rescuedCount)} rescued`;
    const rows = cs.map((r) => `${r.name} ${r.cls} ${r.status} ${r.lastSync}`);
    const imaps = d.imapProviders.map((i) => `IMAP ${i.name} ${i.folder}`);
    const ls = [head, ...rows, ...imaps];
    out(fmtOut(opts.json, { ...d, url: baseUrl, connectors: cs }, ls));
  });
}
const parseCsv = (raw: string): string[][] =>
  raw
    .replace(/^\u{FEFF}/u, "")
    .split(/\r?\n/u)
    .filter((l) => l.trim().length > 0)
    .map((l) =>
      [...l.matchAll(/(?:^|,)("(?:""|[^"])*"|[^,]*)/gu)].map((m) => {
        const v = m[1] ?? "";
        return v.startsWith('"') ? v.slice(1, -1).replaceAll('""', '"') : v;
      }),
    );
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/u;
const NUM_RE = /^-?\$?[\d,]+(?:\.\d+)?$/u;
const cell = (r: readonly string[], i: number) => (r[i] ?? "").trim();
function checkCsv(
  csv: string,
  spec: string,
  accts: Set<string>,
  dr: DateRange,
) {
  const parts = spec.split(",");
  const label = parts[0] ?? "";
  const amt = parts[1] ?? "";
  const rows = parseCsv(csv);
  const hdr = (rows[0] ?? []).map((h) => h.trim());
  const miss = parts.slice(1).filter((c) => !hdr.includes(c));
  if (miss.length > 0) throw new Error(`${label} missing: ${miss.join(", ")}`);
  const di = hdr.indexOf("Date");
  const ai = hdr.indexOf("Account");
  const vi = hdr.indexOf(amt);
  for (const [i, rec] of rows.slice(1).entries()) {
    const d = cell(rec, di);
    const a = cell(rec, ai);
    const v = cell(rec, vi);
    if (!a || !DATE_RE.test(d) || !NUM_RE.test(v))
      throw new Error(`${label} r${String(i + 2)} bad`);
    accts.add(a);
    if (dr.earliest === null || d < dr.earliest) dr.earliest = d;
    if (dr.latest === null || d > dr.latest) dr.latest = d;
  }
  return Math.max(0, rows.length - 1);
}
const TX_SPEC = "Transactions,Amount,Date,Merchant,Category,Account";
const BAL_SPEC = "Balances,Balance,Date,Account";
const POST_HDR = { "Content-Type": "application/json" };
export function financeImportMonarchCommand(opts: Opts, deps: Deps = {}) {
  return runCmd(deps, async (out) => {
    const txPath = opts.transactions?.trim() ?? "";
    if (!txPath) throw new Error("--transactions <path> is required.");
    const read = deps.readFile ?? ((f: string) => Bun.file(f).text());
    const bal = opts.balances;
    const txCsv = await read(txPath);
    const balCsv = bal === undefined ? undefined : await read(bal);
    const accts = new Set<string>();
    const dr: DateRange = { earliest: null, latest: null };
    const tx = checkCsv(txCsv, TX_SPEC, accts, dr);
    const bc = balCsv === undefined ? 0 : checkCsv(balCsv, BAL_SPEC, accts, dr);
    let srv: { status?: string | undefined } | undefined;
    if (opts.dryRun !== true) {
      const fetchFn = deps.fetchFn ?? globalThis.fetch;
      const body = JSON.stringify({
        transactionsCsv: txCsv,
        balancesCsv: balCsv,
      });
      const url = `${normUrl(opts.url)}/api/import/monarch`;
      const res = await fetchFn(url, {
        method: "POST",
        headers: POST_HDR,
        body,
      });
      if (!res.ok) throw new Error(`HTTP ${String(res.status)}`);
      const j: unknown = await res.json().catch(() => null);
      srv = z.object({ status: s.optional() }).safeParse(j).data;
    }
    const summary = {
      dryRun: opts.dryRun === true,
      transactionsFile: path.basename(txPath),
      balancesFile: bal === undefined ? null : path.basename(bal),
      transactionCount: tx,
      balanceRowCount: bc,
      accountCount: accts.size,
      dateRange: dr,
      serverResponse: srv,
    };
    const line = `${summary.dryRun ? "dry-run" : "imported"} tx=${String(tx)} bal=${String(bc)}`;
    out(fmtOut(opts.json, summary, [line]));
  });
}
const B = { type: "boolean", default: false } as const;
const S = { type: "string" } as const;
const FLAG_O = { json: B, "dry-run": B, url: S, transactions: S, balances: S };
export function parseFinanceFlags(args: string[]) {
  try {
    return parseArgs({ args, options: FLAG_O, allowPositionals: true });
  } catch (error) {
    console.error(`Error: ${errMsg(error)}\nRun \`toolkit finance --help\`.`);
    return null;
  }
}
export async function handleFinanceCommand(sub?: string, args: string[] = []) {
  if (sub === "account") {
    process.exitCode = await handleAccountCommand(args, DEFAULT_FINANCE_URL);
    return;
  }
  const hasH = args.includes("-h") || args.includes("--help");
  if (sub === undefined || hasH || /^(?:-h|--help|help)?$/u.test(sub)) {
    console.log(
      "toolkit finance <account|auth|status|import-monarch|providers>",
    );
    return;
  }
  const r = parseFinanceFlags(args);
  if (!r) {
    process.exitCode = 2;
    return;
  }
  const o: Opts = { ...r.values, dryRun: r.values["dry-run"] };
  const cmds: Record<string, () => Promise<number> | number> = {
    auth: () => financeAuthCommand(r.positionals[0], o),
    status: () => financeStatusCommand(o),
    "import-monarch": () => financeImportMonarchCommand(o),
    providers: () => {
      const ps = listFinanceProviders();
      const ls = ps.map((x) => `${x.id} ${x.credentialClass} ${x.itemTitle}`);
      const v = { vault: FINANCES_AUTOMATION_VAULT, providers: ps };
      console.log(fmtOut(o.json, v, ls));
      return 0;
    },
  };
  const fn = cmds[sub];
  if (!fn) console.error(`Unknown '${sub}'. Run \`toolkit finance --help\`.`);
  process.exitCode = fn ? await fn() : 2;
}
