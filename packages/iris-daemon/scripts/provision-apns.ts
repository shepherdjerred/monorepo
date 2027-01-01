import { createPrivateKey } from "node:crypto";
import path from "node:path";
import { z } from "zod";
import { spawnAndCapture } from "#src/node/spawn-capture.ts";

const root = path.resolve(import.meta.dir, "../../..");
const identifier = z.string().regex(/^[A-Z0-9]{10}$/u);
const Platform = z.object({
  onePassword: z.object({
    vaultId: z.string().regex(/^[a-z0-9]+$/u),
  }),
});
const Registry = z.object({
  teamId: identifier,
  pushKeys: z.array(
    z.object({
      key: z.string(),
      onepasswordItemTitle: z.string().regex(/^[\w-]+$/u),
    }),
  ),
});

async function readField(
  vaultId: string,
  item: string,
  field: "key_id" | "private_key_pem",
) {
  const result = await spawnAndCapture(
    [
      "scripts/onepassword/with-service-account.sh",
      "op",
      "read",
      `op://${vaultId}/${item}/push_key/${field}`,
    ],
    { cwd: root },
  );
  if (result.exitCode !== 0) {
    throw new Error(
      `Cannot read ${item}/push_key/${field} from 1Password. Check apple-portal provisioning.`,
    );
  }
  return result.stdout.trim();
}

// Never put the APNs material in the command, logs, environment or a local file.
// The final rename replaces the old credential only after the complete transfer.
const install = [
  "set -eu",
  "umask 077",
  'cd "$HOME/.iris/secrets"',
  "stage=$(mktemp ./apns.json.XXXXXXXX)",
  String.raw`trap "rm -f -- \"$stage\"" EXIT`,
  'cat > "$stage"',
  'test "$(wc -c < "$stage" | tr -d " ")" = "$1"',
  'mv -f "$stage" ./apns.json',
].join("\n");

async function main() {
  const platform = Platform.parse(
    await Bun.file(
      path.join(root, "packages/homelab/src/platform-model.json"),
    ).json(),
  );
  const { vaultId } = platform.onePassword;
  const registry = Registry.parse(
    await Bun.file(
      path.join(root, "packages/homelab/src/apple-apps.json"),
    ).json(),
  );
  const item = registry.pushKeys.find(
    (entry) => entry.key === "iris",
  )?.onepasswordItemTitle;
  if (item === undefined)
    throw new Error("Iris APNs key missing from Apple registry.");
  const keyId = identifier.parse(await readField(vaultId, item, "key_id"));
  const privateKeyPem = await readField(vaultId, item, "private_key_pem");
  if (
    createPrivateKey(privateKeyPem).asymmetricKeyDetails?.namedCurve !==
    "prime256v1"
  ) {
    throw new Error("Invalid Apple push signing key.");
  }
  const stdin = JSON.stringify({
    keyId,
    teamId: registry.teamId,
    privateKeyPem,
  });
  // jobs uses fish as its login shell. Leave stdin free for the key material.
  const command = `bash -c '${install}' iris-install ${String(Buffer.byteLength(stdin))}`;
  const result = await spawnAndCapture(
    ["ssh", "-o", "BatchMode=yes", "jobs", command],
    { stdin },
  );
  if (result.exitCode !== 0)
    throw new Error("Could not install Iris APNs credential on jobs.");
  process.stdout.write("Installed the Iris push credential on jobs.\n");
}

if (import.meta.main) await main();
