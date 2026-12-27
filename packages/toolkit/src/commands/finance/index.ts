import path from "node:path";
import { parseArgs } from "node:util";
import { z } from "zod";
import * as h from "#commands/finance/helpers.ts";

type Opts = {
  readonly dryRun?: boolean | undefined;
  readonly json?: boolean | undefined;
  readonly url?: string | undefined;
  readonly transactions?: string | undefined;
  readonly balances?: string | undefined;
};
type DateRange = { earliest: string | null; latest: string | null };
type Deps = {
  readonly out?: (l: string) => void;
  readonly err?: (l: string) => void;
  readonly fetchFn?: (
    i: string | URL | Request,
    init?: RequestInit,
  ) => Promise<Response>;
  readonly readFile?: (p: string) => Promise<string>;
  readonly runOp?: typeof h.financeIo.defaultRunOp;
  readonly launchBrowserFlow?: (sp: h.FinanceProviderSpec) => Promise<void>;
  readonly acquireCredential?: (sp: h.FinanceProviderSpec) => Promise<string>;
};

const s = z.string();
const n = z.number();
const RowSchema = z.object({
  id: s,
  name: s,
  count: n,
  status: s,
  lastSync: s,
  cls: z.enum(["c0", "c1", "c2"]),
});
const SyncStatusSchema = z.object({
  result: z.object({
    data: z.object({
      tiers: z.array(z.object({ tier: s, rows: z.array(RowSchema) })),
      imapProviders: z.array(
        z.object({ id: s, name: s, folder: s, vault: s, parsed30d: n }),
      ),
      syncedCount: n,
      totalAccounts: n,
      rescuedCount: n,
    }),
  }),
});

const errMsg = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

function emitAuth(
  spec: h.FinanceProviderSpec,
  action: "dry-run" | "updated" | "created",
  json: boolean | undefined,
  out: (l: string) => void,
): void {
  out(
    json === true
      ? JSON.stringify(
          { ...spec, provider: spec.id, action, secretRedacted: true },
          null,
          2,
        )
      : [
          `Provider:     ${spec.displayName} (${spec.id})`,
          `Class:        ${spec.credentialClass}`,
          `1P Vault:     ${spec.vault}`,
          `1P Item:      ${spec.itemTitle} [field: ${spec.fieldLabel}]`,
          `Browser MFA:  ${spec.requiresLocalBrowser ? "required (personal MacBook)" : "not required"}`,
          `Status:       ${action} (secret value redacted)`,
          "Instructions:",
          ...spec.instructions.map((line) => `  - ${line}`),
        ].join("\n"),
  );
}

function resolveProvider(
  arg: string | undefined,
  err: (l: string) => void,
): h.FinanceProviderSpec | null {
  const list = h
    .listFinanceProviders()
    .map((p) => p.id)
    .join(", ");
  if (arg === undefined || arg.trim().length === 0) {
    err(`Error: missing <provider>. Supported providers: ${list}`);
    return null;
  }
  if (/okta|work[-_]?sso|sso/iu.test(arg)) {
    err(
      `Error: provider '${arg}' is forbidden. Work Okta/SSO credentials must never be stored in ${h.FINANCES_AUTOMATION_VAULT}.`,
    );
    return null;
  }
  const spec = h.getFinanceProvider(arg);
  if (spec === undefined)
    err(`Error: unknown provider '${arg}'. Supported providers: ${list}`);
  return spec ?? null;
}

const defaultLaunch = async (sp: h.FinanceProviderSpec) => {
  if (process.platform === "darwin")
    await Bun.spawn(["open", sp.loginUrl], { windowsHide: true }).exited;
};
const defaultAcquire = async (sp: h.FinanceProviderSpec) => {
  if (process.stdin.isTTY)
    throw new Error(
      `Interactive stdin capture requires piping ${sp.fieldLabel} over stdin (e.g. \`pbpaste | toolkit finance auth ${sp.id}\`) so secrets never appear in shell history or argv.`,
    );
  return new Response(Bun.stdin.stream()).text();
};

export async function financeAuthCommand(
  providerArg: string | undefined,
  options: Opts,
  deps: Deps = {},
): Promise<number> {
  const [out, err] = [deps.out ?? console.log, deps.err ?? console.error];
  const spec = resolveProvider(providerArg, err);
  if (spec === null) return h.FINANCE_EXIT_CODES.error;
  let secret: string | undefined;
  try {
    h.assertVaultIsolation(spec);
    if (options.dryRun === true) {
      emitAuth(spec, "dry-run", options.json, out);
      return h.FINANCE_EXIT_CODES.ok;
    }
    if (spec.requiresLocalBrowser)
      await (deps.launchBrowserFlow ?? defaultLaunch)(spec);
    const raw = await (deps.acquireCredential ?? defaultAcquire)(spec);
    secret = raw.trim();
    const action = await h.financeIo.persistToVault(
      spec,
      secret,
      deps.runOp ?? h.financeIo.defaultRunOp,
    );
    emitAuth(spec, action, options.json, out);
    return h.FINANCE_EXIT_CODES.ok;
  } catch (error: unknown) {
    err(
      `Error: ${h.redactSecrets(errMsg(error), secret === undefined ? [] : [secret])}`,
    );
    return h.FINANCE_EXIT_CODES.error;
  }
}

function emitStatus(
  d: z.infer<typeof SyncStatusSchema>["result"]["data"],
  url: string,
  json: boolean | undefined,
  out: (l: string) => void,
): void {
  const connectors = d.tiers.flatMap((t) =>
    t.rows.map((r) => ({ tier: t.tier, ...r, class: r.cls })),
  );
  if (json === true) {
    out(JSON.stringify({ ...d, url, connectors }, null, 2));
    return;
  }
  const rows = connectors.map(
    (r) =>
      `${r.name.slice(0, 24).padEnd(24)} ${r.cls.toUpperCase().padEnd(6)} ${String(r.count).padStart(5)}  ${r.status.slice(0, 18).padEnd(18)} ${r.lastSync}`,
  );
  const imap = d.imapProviders.map(
    (i) =>
      `  - ${i.name.padEnd(20)} folder=${i.folder} vault=${i.vault} parsed30d=${String(i.parsed30d)}`,
  );
  out(
    [
      `Finance service: ${url}`,
      `Accounts:        ${String(d.syncedCount)}/${String(d.totalAccounts)} synced | ${String(d.rescuedCount)} rescued`,
      "",
      `${"CONNECTOR".padEnd(24)} ${"CLASS".padEnd(6)} ${"ACCTS".padStart(5)}  ${"STATUS".padEnd(18)} LAST SYNC`,
      `${"-".repeat(24)} ${"-".repeat(6)} ${"-".repeat(5)}  ${"-".repeat(18)} ${"-".repeat(14)}`,
      ...rows,
      ...(imap.length > 0 ? ["", "IMAP Receipt Parsers:", ...imap] : []),
    ].join("\n"),
  );
}

export async function financeStatusCommand(
  options: Opts,
  deps: Deps = {},
): Promise<number> {
  const [out, err] = [deps.out ?? console.log, deps.err ?? console.error];
  let baseUrl: string;
  try {
    baseUrl = h.financeIo.normalizeFinanceUrl(options.url);
  } catch {
    err(`Error: invalid --url '${options.url ?? ""}'.`);
    return h.FINANCE_EXIT_CODES.error;
  }
  const endpoint = `${baseUrl}/trpc/sync.status`;
  try {
    const res = await (deps.fetchFn ?? globalThis.fetch)(endpoint, {
      headers: { Accept: "application/json" },
    });
    if (!res.ok)
      throw new Error(`HTTP ${String(res.status)} ${res.statusText}`);
    const parsed = SyncStatusSchema.safeParse(await res.json());
    if (!parsed.success)
      throw new Error(
        `unexpected response shape: ${parsed.error.issues[0]?.message ?? "invalid payload"}`,
      );
    emitStatus(parsed.data.result.data, baseUrl, options.json, out);
    return h.FINANCE_EXIT_CODES.ok;
  } catch (error: unknown) {
    err(
      `Error: failed to reach ${endpoint}: ${h.redactSecrets(errMsg(error))}`,
    );
    return h.FINANCE_EXIT_CODES.error;
  }
}

const TX_COLS = ["Date", "Merchant", "Category", "Account", "Amount"] as const;
const BAL_COLS = ["Date", "Balance", "Account"] as const;

function emitImport(
  summary: {
    dryRun: boolean;
    transactionsFile: string;
    balancesFile: string | null;
    transactionCount: number;
    balanceRowCount: number;
    accountCount: number;
    dateRange: DateRange;
    serverResponse?: { status?: string | undefined };
  },
  json: boolean | undefined,
  out: (l: string) => void,
): void {
  const { earliest, latest } = summary.dateRange;
  const range =
    earliest !== null && latest !== null ? `${earliest} .. ${latest}` : "none";
  const bal = summary.balancesFile === null ? "" : ` (${summary.balancesFile})`;
  const srv = summary.serverResponse?.status;
  out(
    json === true
      ? JSON.stringify(summary, null, 2)
      : [
          `Mode:          ${summary.dryRun ? "dry-run (validated locally)" : "imported"}`,
          `Transactions:  ${String(summary.transactionCount)} rows (${summary.transactionsFile})`,
          `Balances:      ${String(summary.balanceRowCount)} rows${bal}`,
          `Accounts:      ${String(summary.accountCount)} unique accounts`,
          `Date range:    ${range}`,
          ...(srv === undefined ? [] : [`Server status: ${srv}`]),
        ].join("\n"),
  );
}

export async function financeImportMonarchCommand(
  options: Opts,
  deps: Deps = {},
): Promise<number> {
  const [out, err] = [deps.out ?? console.log, deps.err ?? console.error];
  const txPath = options.transactions?.trim() ?? "";
  if (txPath.length === 0) {
    err(
      "Error: --transactions <path> is required (e.g. `toolkit finance import-monarch --transactions ./transactions.csv`).",
    );
    return h.FINANCE_EXIT_CODES.error;
  }
  const read = deps.readFile ?? h.financeIo.defaultReadFile;
  const bal = options.balances;
  try {
    const txCsv = await read(txPath);
    const balCsv = bal === undefined ? undefined : await read(bal);
    const accounts = new Set<string>();
    const dateRange: DateRange = { earliest: null, latest: null };
    const transactionCount = h.financeIo.validateCsvTable(
      { csv: txCsv, cols: TX_COLS, label: "Transactions", amt: "Amount" },
      accounts,
      dateRange,
    );
    const balanceRowCount =
      balCsv === undefined
        ? 0
        : h.financeIo.validateCsvTable(
            { csv: balCsv, cols: BAL_COLS, label: "Balances", amt: "Balance" },
            accounts,
            dateRange,
          );
    const serverResponse =
      options.dryRun === true
        ? undefined
        : await h.financeIo.postMonarch(
            options.url,
            txCsv,
            balCsv,
            deps.fetchFn ?? globalThis.fetch,
          );
    emitImport(
      {
        dryRun: options.dryRun === true,
        transactionsFile: path.basename(txPath),
        balancesFile: bal === undefined ? null : path.basename(bal),
        transactionCount,
        balanceRowCount,
        accountCount: accounts.size,
        dateRange,
        ...(serverResponse === undefined ? {} : { serverResponse }),
      },
      options.json,
      out,
    );
    return h.FINANCE_EXIT_CODES.ok;
  } catch (error: unknown) {
    err(`Error: ${h.redactSecrets(errMsg(error))}`);
    return h.FINANCE_EXIT_CODES.error;
  }
}

export function parseFinanceFlags(args: string[]) {
  try {
    return parseArgs({
      args,
      options: {
        json: { type: "boolean", default: false },
        "dry-run": { type: "boolean", default: false },
        url: { type: "string" },
        transactions: { type: "string" },
        balances: { type: "string" },
      },
      allowPositionals: true,
    });
  } catch (error) {
    console.error(
      `Error: ${errMsg(error)}\nRun \`toolkit finance --help\` for usage.`,
    );
    return null;
  }
}

export async function handleFinanceCommand(
  sub: string | undefined,
  args: string[],
): Promise<void> {
  if (
    sub === undefined ||
    /^(?:--help|-h|help)?$/u.test(sub) ||
    args.includes("--help") ||
    args.includes("-h")
  ) {
    console.log(
      `Usage: toolkit finance <auth|status|import-monarch|providers> [options]\nCommands: auth <provider> | status | import-monarch | providers\nFlags: --dry-run, --json, --url <url> (default ${h.DEFAULT_FINANCE_URL}), --transactions <path>, --balances <path>\nSecurity: writes target '${h.FINANCES_AUTOMATION_VAULT}' only; passwords/TOTP/Okta forbidden. Exit: 0 ok, 2 error.`,
    );
    return;
  }
  const parsed = parseFinanceFlags(args);
  if (parsed === null) {
    process.exitCode = h.FINANCE_EXIT_CODES.error;
    return;
  }
  const opts: Opts = { ...parsed.values, dryRun: parsed.values["dry-run"] };
  switch (sub) {
    case "auth":
      process.exitCode = await financeAuthCommand(parsed.positionals[0], opts);
      return;
    case "status":
      process.exitCode = await financeStatusCommand(opts);
      return;
    case "import-monarch":
      process.exitCode = await financeImportMonarchCommand(opts);
      return;
    case "providers": {
      const providers = h.listFinanceProviders();
      const body =
        opts.json === true
          ? JSON.stringify(
              { vault: h.FINANCES_AUTOMATION_VAULT, providers },
              null,
              2,
            )
          : [
              `Vault: ${h.FINANCES_AUTOMATION_VAULT}`,
              ...providers.map(
                (p) =>
                  `  ${p.id.padEnd(13)} ${p.credentialClass.padEnd(22)} ${p.itemTitle}`,
              ),
            ].join("\n");
      console.log(body);
      process.exitCode = h.FINANCE_EXIT_CODES.ok;
      return;
    }
    default:
      console.error(
        `Error: unknown finance subcommand '${sub}'.\nRun \`toolkit finance --help\` for usage.`,
      );
      process.exitCode = h.FINANCE_EXIT_CODES.error;
  }
}
