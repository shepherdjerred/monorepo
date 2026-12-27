import { describe, expect, test } from "vitest";
import { z } from "zod";
import {
  FINANCE_EXIT_CODES,
  financeAuthCommand,
} from "#commands/finance/auth.ts";
import { financeImportMonarchCommand } from "#commands/finance/import-monarch.ts";
import { parseFinanceFlags } from "#commands/finance/index.ts";
import {
  assertSafeCredentialPayload,
  assertVaultIsolation,
  FINANCE_PROVIDERS,
  FINANCES_AUTOMATION_VAULT,
  type FinanceProviderId,
  type FinanceProviderSpec,
  getFinanceProvider,
  isForbiddenCredentialKey,
  listFinanceProviders,
  redactSecrets,
} from "#commands/finance/providers.ts";
import {
  DEFAULT_FINANCE_URL,
  financeStatusCommand,
} from "#commands/finance/status.ts";

const EXPECTED_PROVIDERS: readonly FinanceProviderId[] = [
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
];

const AuthJsonSchema = z.object({
  provider: z.string(),
  vault: z.string(),
  action: z.string(),
  secretRedacted: z.boolean(),
});

const StatusJsonSchema = z.object({
  syncedCount: z.number(),
  rescuedCount: z.number(),
});

const ImportJsonSchema = z.object({
  dryRun: z.boolean(),
  transactionCount: z.number(),
  balanceRowCount: z.number(),
  accountCount: z.number(),
  dateRange: z.object({
    earliest: z.string().nullable(),
    latest: z.string().nullable(),
  }),
});

describe("finance provider registry & vault isolation", () => {
  test("contains all 13 supported providers with valid credential classes", () => {
    const providers = listFinanceProviders();
    expect(providers).toHaveLength(EXPECTED_PROVIDERS.length);
    for (const id of EXPECTED_PROVIDERS) {
      const spec = getFinanceProvider(id);
      expect(spec).toBeDefined();
      expect(spec?.id).toBe(id);
      expect(spec?.itemTitle.startsWith(`finance-${id}-`)).toBe(true);
    }

    expect(FINANCE_PROVIDERS.simplefin.credentialClass).toBe(
      "class0_readonly_token",
    );
    expect(FINANCE_PROVIDERS.snaptrade.credentialClass).toBe(
      "class0_readonly_token",
    );
    expect(FINANCE_PROVIDERS.teller.credentialClass).toBe(
      "class0_readonly_token",
    );
    expect(FINANCE_PROVIDERS.fidelity.credentialClass).toBe(
      "class1_oauth_refresh",
    );
    expect(FINANCE_PROVIDERS.costco.credentialClass).toBe(
      "class2_session_cookie",
    );
    expect(getFinanceProvider("unknown-bank")).toBeUndefined();
  });

  test("enforces Finances-Automation vault isolation on every provider", () => {
    for (const spec of listFinanceProviders()) {
      expect(spec.vault).toBe(FINANCES_AUTOMATION_VAULT);
      expect(spec.vault).toBe("Finances-Automation");
      expect(() => {
        assertVaultIsolation(spec);
      }).not.toThrow();
    }

    const tamperedVault = {
      id: FINANCE_PROVIDERS.simplefin.id,
      vault: "Homelab",
      fieldLabel: FINANCE_PROVIDERS.simplefin.fieldLabel,
    };
    expect(() => {
      assertVaultIsolation(tamperedVault);
    }).toThrow(/Vault isolation violation/u);

    const tamperedField: FinanceProviderSpec = {
      ...FINANCE_PROVIDERS.simplefin,
      fieldLabel: "bank_password",
    };
    expect(() => {
      assertVaultIsolation(tamperedField);
    }).toThrow(/Credential policy violation/u);
  });

  test("forbids raw bank passwords, TOTP seeds, and work Okta/SSO credentials", () => {
    expect(isForbiddenCredentialKey("password")).toBe(true);
    expect(isForbiddenCredentialKey("bank_password")).toBe(true);
    expect(isForbiddenCredentialKey("totp_seed")).toBe(true);
    expect(isForbiddenCredentialKey("okta_token")).toBe(true);
    expect(isForbiddenCredentialKey("work_sso")).toBe(true);
    expect(isForbiddenCredentialKey("refresh_token")).toBe(false);
    expect(isForbiddenCredentialKey("session_bundle")).toBe(false);

    expect(() => {
      assertSafeCredentialPayload(
        "otpauth://totp/Bank:user?secret=JBSWY3DPEHPK3PXP",
      );
    }).toThrow(/TOTP\/MFA seeds/u);
    expect(() => {
      assertSafeCredentialPayload("https://company.okta.com/oauth2/token");
    }).toThrow(/Okta\/SSO/u);
    expect(() => {
      assertSafeCredentialPayload(
        JSON.stringify({ bank_password: "super-secret-password" }),
      );
    }).toThrow(/forbidden field 'bank_password'/u);
    expect(() => {
      assertSafeCredentialPayload(
        JSON.stringify({ refresh_token: "rt_valid_token_value" }),
      );
    }).not.toThrow();
  });
});

describe("finance CLI argument parsing", () => {
  test("parses auth, status, and import-monarch flags", () => {
    const authParsed = parseFinanceFlags(["fidelity", "--dry-run", "--json"]);
    expect(authParsed?.positionals).toEqual(["fidelity"]);
    expect(authParsed?.values["dry-run"]).toBe(true);
    expect(authParsed?.values.json).toBe(true);

    const statusParsed = parseFinanceFlags([
      "--url",
      "https://finance.example.test",
      "--json",
    ]);
    expect(statusParsed?.values.url).toBe("https://finance.example.test");
    expect(statusParsed?.values.json).toBe(true);

    const importParsed = parseFinanceFlags([
      "--transactions",
      "/tmp/tx.csv",
      "--balances",
      "/tmp/bal.csv",
      "--dry-run",
    ]);
    expect(importParsed?.values.transactions).toBe("/tmp/tx.csv");
    expect(importParsed?.values.balances).toBe("/tmp/bal.csv");
    expect(importParsed?.values["dry-run"]).toBe(true);
  });

  test("rejects unknown CLI flags cleanly", () => {
    const originalError = console.error;
    const errors: string[] = [];
    console.error = (...args: unknown[]) => {
      errors.push(args.map(String).join(" "));
    };
    try {
      const parsed = parseFinanceFlags(["--bogus-flag"]);
      expect(parsed).toBeNull();
      expect(errors.join("\n")).toContain("toolkit finance --help");
    } finally {
      console.error = originalError;
    }
  });
});

describe("finance auth command", () => {
  test("--dry-run never launches browser or invokes op and outputs vault metadata", async () => {
    const out: string[] = [];
    const err: string[] = [];
    let opCalled = false;
    let browserCalled = false;

    const code = await financeAuthCommand(
      "fidelity",
      { dryRun: true, json: true },
      {
        out: (line) => out.push(line),
        err: (line) => err.push(line),
        runOp: async () => {
          opCalled = true;
          return { exitCode: 0, stdout: "", stderr: "" };
        },
        launchBrowserFlow: async () => {
          browserCalled = true;
        },
      },
    );

    expect(code).toBe(FINANCE_EXIT_CODES.ok);
    expect(err).toHaveLength(0);
    expect(opCalled).toBe(false);
    expect(browserCalled).toBe(false);

    const parsed = AuthJsonSchema.parse(JSON.parse(out.join("\n")));
    expect(parsed.provider).toBe("fidelity");
    expect(parsed.vault).toBe(FINANCES_AUTOMATION_VAULT);
    expect(parsed.action).toBe("dry-run");
    expect(parsed.secretRedacted).toBe(true);
  });

  test("rejects okta / work SSO provider attempts immediately", async () => {
    const err: string[] = [];
    const code = await financeAuthCommand(
      "okta",
      { dryRun: true },
      {
        err: (line) => err.push(line),
      },
    );
    expect(code).toBe(FINANCE_EXIT_CODES.error);
    expect(err.join("\n")).toContain("forbidden");
  });

  test("persists refreshed token ONLY to Finances-Automation and redacts secret from output and errors", async () => {
    const secretToken = "rt_live_super_secret_token_987654321";
    const out: string[] = [];
    const err: string[] = [];
    const opCalls: { args: readonly string[]; stdin?: string }[] = [];
    let browserLaunched = false;

    const code = await financeAuthCommand(
      "costco",
      { dryRun: false, json: true },
      {
        out: (line) => out.push(line),
        err: (line) => err.push(line),
        launchBrowserFlow: async () => {
          browserLaunched = true;
        },
        acquireCredential: async () => secretToken,
        runOp: async (args, options) => {
          opCalls.push({
            args,
            ...(options?.stdin === undefined ? {} : { stdin: options.stdin }),
          });
          if (args[0] === "item" && args[1] === "get") {
            return { exitCode: 1, stdout: "", stderr: "not found" };
          }
          return { exitCode: 0, stdout: "{}", stderr: "" };
        },
      },
    );

    expect(code).toBe(FINANCE_EXIT_CODES.ok);
    expect(browserLaunched).toBe(true);
    expect(opCalls).toHaveLength(2);
    for (const call of opCalls) {
      expect(call.args).toContain("--vault");
      expect(call.args).toContain(FINANCES_AUTOMATION_VAULT);
      expect(call.args.join(" ")).not.toContain(secretToken);
    }
    expect(out.join("\n")).not.toContain(secretToken);
    expect(err.join("\n")).not.toContain(secretToken);

    const errOut: string[] = [];
    const failCode = await financeAuthCommand(
      "simplefin",
      { dryRun: false },
      {
        err: (line) => errOut.push(line),
        acquireCredential: async () => secretToken,
        runOp: async (args) => {
          if (args[0] === "item" && args[1] === "get") {
            return { exitCode: 0, stdout: "{}", stderr: "" };
          }
          return {
            exitCode: 1,
            stdout: "",
            stderr: `invalid value ${secretToken} Bearer my_secret_bearer`,
          };
        },
      },
    );

    expect(failCode).toBe(FINANCE_EXIT_CODES.error);
    expect(errOut.join("\n")).not.toContain(secretToken);
    expect(errOut.join("\n")).not.toContain("my_secret_bearer");
    expect(errOut.join("\n")).toContain("[REDACTED]");
  });
});

describe("finance status command", () => {
  test("renders concise table and JSON summary from tRPC sync.status", async () => {
    let requestedUrl = "";
    const mockFetch = async (input: string | URL | Request) => {
      requestedUrl =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;
      return Response.json({
        result: {
          data: {
            tiers: [
              {
                tier: "Tier 1",
                rows: [
                  {
                    id: "simplefin",
                    name: "SimpleFIN Bridge",
                    covers: "Checking & Savings",
                    count: 4,
                    status: "Healthy",
                    lastSync: "5m ago",
                    cls: "c0",
                    clsLabel: "Class 0",
                  },
                ],
              },
            ],
            imapProviders: [
              {
                id: "amazon",
                name: "Amazon Receipts",
                folder: "Receipts/Amazon",
                vault: FINANCES_AUTOMATION_VAULT,
                parsed30d: 12,
              },
            ],
            syncedCount: 14,
            totalAccounts: 15,
            rescuedCount: 3,
          },
        },
      });
    };

    const textOut: string[] = [];
    const codeText = await financeStatusCommand(
      { json: false },
      { fetchFn: mockFetch, out: (l) => textOut.push(l) },
    );
    expect(codeText).toBe(FINANCE_EXIT_CODES.ok);
    expect(requestedUrl).toBe(`${DEFAULT_FINANCE_URL}/trpc/sync.status`);
    expect(textOut.join("\n")).toContain("14/15 synced | 3 rescued");
    expect(textOut.join("\n")).toContain("SimpleFIN Bridge");

    const jsonOut: string[] = [];
    const codeJson = await financeStatusCommand(
      { url: "https://finance.local.test/", json: true },
      { fetchFn: mockFetch, out: (l) => jsonOut.push(l) },
    );
    expect(codeJson).toBe(FINANCE_EXIT_CODES.ok);
    expect(requestedUrl).toBe("https://finance.local.test/trpc/sync.status");
    const parsed = StatusJsonSchema.parse(JSON.parse(jsonOut.join("\n")));
    expect(parsed.syncedCount).toBe(14);
    expect(parsed.rescuedCount).toBe(3);
  });
});

describe("finance import-monarch command", () => {
  const sampleTransactionsCsv = [
    "Date,Merchant,Category,Account,Original Statement,Notes,Amount",
    '2026-12-01,Secret Coffee Shop,Dining,Chase Sapphire,"POS SECRET STATEMENT 1234","Private note about SSN 999-00-1234",-12.50',
    '2026-12-15,Costco Wholesale,Groceries,Costco Citi,"COSTCO #102","",-245.10',
  ].join("\n");

  const sampleBalancesCsv = [
    "Date,Balance,Account",
    "2026-12-15,5420.11,Chase Sapphire",
    "2026-12-15,12000.00,Fidelity Brokerage",
  ].join("\n");

  test("--dry-run validates CSVs and summarizes counts without leaking sensitive fields", async () => {
    const out: string[] = [];
    const err: string[] = [];
    let fetchCalled = false;

    const code = await financeImportMonarchCommand(
      {
        transactions: "/tmp/monarch-transactions.csv",
        balances: "/tmp/monarch-balances.csv",
        dryRun: true,
        json: true,
      },
      {
        out: (l) => out.push(l),
        err: (l) => err.push(l),
        readFile: async (p) =>
          p.includes("balances") ? sampleBalancesCsv : sampleTransactionsCsv,
        fetchFn: async () => {
          fetchCalled = true;
          return Response.json({});
        },
      },
    );

    expect(code).toBe(FINANCE_EXIT_CODES.ok);
    expect(err).toHaveLength(0);
    expect(fetchCalled).toBe(false);

    const outputText = out.join("\n");
    expect(outputText).not.toContain("Secret Coffee Shop");
    expect(outputText).not.toContain("POS SECRET STATEMENT");
    expect(outputText).not.toContain("999-00-1234");
    expect(outputText).not.toContain("5420.11");

    const parsed = ImportJsonSchema.parse(JSON.parse(outputText));
    expect(parsed.dryRun).toBe(true);
    expect(parsed.transactionCount).toBe(2);
    expect(parsed.balanceRowCount).toBe(2);
    expect(parsed.accountCount).toBe(3);
    expect(parsed.dateRange).toEqual({
      earliest: "2026-12-01",
      latest: "2026-12-15",
    });
  });

  test("redactSecrets strips explicit secrets and bearer/token patterns", () => {
    const sanitized = redactSecrets(
      "Authorization: Bearer abc.def.ghi refresh_token=tok_12345 custom=my_secret_xyz",
      ["my_secret_xyz"],
    );
    expect(sanitized).not.toContain("abc.def.ghi");
    expect(sanitized).not.toContain("tok_12345");
    expect(sanitized).not.toContain("my_secret_xyz");
    expect(sanitized).toContain("[REDACTED]");
  });
});
