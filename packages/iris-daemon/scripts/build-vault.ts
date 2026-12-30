import path from "node:path";

const DAEMON_DIR = path.resolve(import.meta.dir, "..");

async function buildVaultBinaries(): Promise<void> {
  // 1. Bundle the browser WebAuthn Passkey client IIFE (includes webauthn-polyfills)
  const clientBuild = await Bun.build({
    entrypoints: [
      path.join(DAEMON_DIR, "src", "vault", "ui", "client-entry.ts"),
    ],
    target: "browser",
    format: "iife",
    minify: true,
  });
  if (!clientBuild.success) {
    const msgs = clientBuild.logs.map((l) => l.message).join("\n");
    throw new Error(`Failed to bundle vault client JS:\n${msgs}`);
  }
  const clientOutput = clientBuild.outputs[0];
  if (clientOutput === undefined) {
    throw new Error("Vault client bundle produced no output");
  }
  const clientJs = await clientOutput.text();

  // 2. Compile root iris-vault daemon binary with embedded client IIFE
  const vaultBuild = await Bun.build({
    entrypoints: [path.join(DAEMON_DIR, "src", "cli", "iris-vault.ts")],
    compile: {
      outfile: path.join(DAEMON_DIR, "dist", "bin", "iris-vault"),
    },
    define: {
      IRIS_VAULT_CLIENT_JS: JSON.stringify(clientJs),
    },
  });
  if (!vaultBuild.success) {
    const msgs = vaultBuild.logs.map((l) => l.message).join("\n");
    throw new Error(`Failed to compile iris-vault:\n${msgs}`);
  }

  // 3. Compile MacBook sync CLI and sandbox request CLI
  for (const [entry, out] of [
    ["iris-vault-sync.ts", "iris-vault-sync"],
    ["iris-vault-req.ts", "iris-vault-req"],
  ] as const) {
    const res = await Bun.build({
      entrypoints: [path.join(DAEMON_DIR, "src", "cli", entry)],
      compile: {
        outfile: path.join(DAEMON_DIR, "dist", "bin", out),
      },
    });
    if (!res.success) {
      const msgs = res.logs.map((l) => l.message).join("\n");
      throw new Error(`Failed to compile ${out}:\n${msgs}`);
    }
  }
}

await buildVaultBinaries();
