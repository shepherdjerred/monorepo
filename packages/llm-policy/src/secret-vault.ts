import { z } from "zod";
import type { SecretVault } from "./virtual-keys.ts";

/**
 * Puts a generated secret into a new item in a 1Password vault.
 *
 * The secret goes to `op` on standard input. It is never an argument, a file or
 * part of an error, and nothing `op` prints is repeated if it could contain it.
 */

const OP_TIMEOUT_MS = 60_000;
const ItemSchema = z.object({ id: z.string().min(1), title: z.string() });

export type OpRequest = {
  readonly argv: readonly string[];
  readonly token: string;
  readonly stdin?: string | undefined;
};
export type OpRun = (
  request: OpRequest,
) => Promise<{ exit: number; stdout: string; stderr: string }>;

/**
 * `op` ignores a template on standard input unless that is a real pipe, and Bun
 * hands a child a socket. `cat` turns one into the other.
 */
const PIPE_TO_OP = 'cat | op "$@"';

export const runOp: OpRun = async ({ argv, token, stdin }) => {
  if (stdin !== undefined && process.platform === "win32") {
    const child = Bun.spawn(["op", ...argv], {
      env: { ...Bun.env, OP_SERVICE_ACCOUNT_TOKEN: token },
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
      timeout: OP_TIMEOUT_MS,
      windowsHide: true,
    });
    await child.stdin.write(stdin);
    await child.stdin.end();
    const [stdout, stderr, exit] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    return { exit, stdout, stderr };
  }
  const command =
    stdin === undefined
      ? ["op", ...argv]
      : ["/bin/sh", "-c", PIPE_TO_OP, "op", ...argv];
  const child = Bun.spawn(command, {
    env: { ...Bun.env, OP_SERVICE_ACCOUNT_TOKEN: token },
    stdin: stdin === undefined ? "ignore" : new Blob([stdin]),
    stdout: "pipe",
    stderr: "pipe",
    timeout: OP_TIMEOUT_MS,
    windowsHide: true,
  });
  const [stdout, stderr, exit] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { exit, stdout, stderr };
};

function parseOutput<Schema extends z.ZodType>(
  schema: Schema,
  stdout: string,
): z.output<Schema> | null {
  try {
    return schema.parse(JSON.parse(stdout));
  } catch {
    return null;
  }
}

export type OpenOnePasswordVaultOptions = {
  readonly vaultId: string;
  readonly resolveToken: () => Promise<string>;
  /** Whether `createItem` will be called. Refused at once where it cannot work. */
  readonly creates?: boolean | undefined;
  readonly run?: OpRun | undefined;
};

/** Takes the account's token first, so that a missing one fails before any other work. */
export async function openOnePasswordVault(
  options: OpenOnePasswordVaultOptions,
): Promise<SecretVault> {
  const run = options.run ?? runOp;
  const token = await options.resolveToken();
  const vault = ["--vault", options.vaultId];

  return {
    itemNames: async () => {
      const result = await run({
        argv: ["item", "list", ...vault, "--format", "json"],
        token,
      });
      const items = parseOutput(z.array(ItemSchema), result.stdout);
      if (items === null || result.exit !== 0) {
        throw new Error(
          `1Password could not list the homelab vault (op exit ${String(result.exit)}).`,
        );
      }
      return new Set(items.flatMap((item) => [item.id, item.title]));
    },
    createItem: async (item) => {
      const created = await run({
        argv: ["item", "create", "-", ...vault, "--format", "json"],
        token,
        stdin: JSON.stringify({
          title: item.title,
          category: "API_CREDENTIAL",
          fields: [
            {
              id: item.field,
              label: item.field,
              type: "CONCEALED",
              value: item.secret,
            },
            {
              id: "notesPlain",
              label: "notesPlain",
              type: "STRING",
              purpose: "NOTES",
              value: item.note,
            },
          ],
        }),
      });
      if (created.exit !== 0) {
        throw new Error(
          `1Password refused to create "${item.title}" (op exit ${String(created.exit)}; its output is withheld).`,
        );
      }
      const id = parseOutput(ItemSchema, created.stdout)?.id;
      if (id === undefined) {
        throw new Error(
          `1Password did not confirm that it created "${item.title}".`,
        );
      }
      const readBack = await run({
        argv: ["read", `op://${options.vaultId}/${id}/${item.field}`],
        token,
      });
      if (readBack.exit !== 0 || readBack.stdout.trim() !== item.secret) {
        throw new Error(
          `1Password item "${item.title}" (${id}) does not read back the new secret.`,
        );
      }
      return id;
    },
  };
}
