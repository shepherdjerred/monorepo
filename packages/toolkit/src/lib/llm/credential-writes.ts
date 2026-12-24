import { z } from "zod";
import {
  resolutionContext,
  opServiceToken,
  type CredentialDeps,
} from "#lib/credentials.ts";
import { HOMELAB_VAULT_ID } from "./credential-specs.ts";

/**
 * Puts a generated secret into a new item in the homelab 1Password vault.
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

export type SecretItem = {
  readonly title: string;
  readonly field: string;
  readonly secret: string;
  readonly note: string;
};

export type SecretVault = {
  /** Titles and IDs of every item in the vault. */
  readonly itemNames: () => Promise<ReadonlySet<string>>;
  /** Creates the item, then reads the field back. Returns the item's ID. */
  readonly createItem: (item: SecretItem) => Promise<string>;
};

/** Takes the account's token first, so that a missing one fails before any other work. */
export async function openSecretVault(
  deps: {
    /** Whether `createItem` will be called. Refused at once where it cannot work. */
    readonly creates?: boolean | undefined;
    readonly run?: OpRun | undefined;
    readonly credentials?: CredentialDeps | undefined;
  } = {},
): Promise<SecretVault> {
  if (deps.creates === true && process.platform === "win32") {
    throw new Error(
      "Writing a secret to 1Password needs a real pipe, which toolkit has only on macOS and Linux. Run this command there.",
    );
  }
  const run = deps.run ?? runOp;
  const token = await opServiceToken(await resolutionContext(deps.credentials));
  const vault = ["--vault", HOMELAB_VAULT_ID];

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
        argv: ["read", `op://${HOMELAB_VAULT_ID}/${id}/${item.field}`],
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
