import { parseArgs } from "node:util";
import { runFinanceRead } from "@shepherdjerred/ops-clients/finance/cli.ts";
import { handleAccountCommand } from "./account.ts";
import { handleImportDocsCommand } from "./import-docs.ts";
import { printOrSaveHints, printSources } from "./sources.ts";

export const FINANCES_AUTOMATION_VAULT = "Finances-Automation" as const;
export const FINANCE_EXIT_CODES = { ok: 0, error: 2 } as const;
export const DEFAULT_FINANCE_URL = "https://finance.tailnet-1a49.ts.net";
type Out = (l: string) => void;
type OpRes = { exitCode: number; stdout: string; stderr: string };
type OpRunner = (
  a: readonly string[],
  o?: { stdin?: string },
) => Promise<OpRes>;
type Fetch = (i: string | URL | Request, o?: RequestInit) => Promise<Response>;
type Opts = Partial<
  Record<"dryRun" | "json", boolean | undefined> &
    Record<"url", string | undefined>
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
export const FINANCE_PROVIDERS = {
  simplefin: p("simplefin", "u", SF),
  snaptrade: p("snaptrade", "s", "SnapTrade|app.snaptrade.com/"),
  usaa: oa("usaa", "USAA|www.usaa.com/my/logon"),
  capone: oa("capone", "Capital One|verified.capitalone.com/auth/signin"),
  citi: oa("citi", "Citi|online.citi.com/US/login.do"),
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
function apiOf(o: Opts, d: Deps, out: Out) {
  const fetchFn = d.fetchFn ?? globalThis.fetch;
  return {
    baseUrl: normUrl(o.url),
    fetchFn: (url: string, init?: RequestInit) => fetchFn(url, init),
    json: o.json === true,
    out,
  };
}
export function financeStatusCommand(opts: Opts, deps: Deps = {}) {
  return runCmd(deps, (out) => printSources(apiOf(opts, deps, out)));
}
export function financeHintsCommand(file?: string, o: Opts = {}, d: Deps = {}) {
  const readFile = d.readFile ?? ((f: string) => Bun.file(f).text());
  return runCmd(d, (out) =>
    printOrSaveHints(file, { ...apiOf(o, d, out), readFile }),
  );
}
const B = { type: "boolean", default: false } as const;
const S = { type: "string" } as const;
const FLAG_O = { json: B, "dry-run": B, url: S };
export function parseFinanceFlags(args: string[]) {
  try {
    return parseArgs({ args, options: FLAG_O, allowPositionals: true });
  } catch (error) {
    console.error(`Error: ${errMsg(error)}\nRun \`toolkit finance --help\`.`);
    return null;
  }
}
export async function handleFinanceCommand(sub?: string, args: string[] = []) {
  const reads = { defaultUrl: DEFAULT_FINANCE_URL };
  if (await runFinanceRead(sub, args, reads)) return;
  if (sub === "account") {
    process.exitCode = await handleAccountCommand(args, DEFAULT_FINANCE_URL);
    return;
  }
  if (sub === "import-docs") {
    process.exitCode = await handleImportDocsCommand(args, DEFAULT_FINANCE_URL);
    return;
  }
  const hasH = args.includes("-h") || args.includes("--help");
  if (sub === undefined || hasH || /^(?:-h|--help|help)?$/u.test(sub)) {
    console.log(
      "toolkit finance <summary|accounts|transactions|cashflow|account|auth|status|hints|import-docs|providers>",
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
    hints: () => financeHintsCommand(r.positionals[0], o),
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
