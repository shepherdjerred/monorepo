import { writeFile } from "node:fs/promises";
import { TsmcHistoryScopeSchema } from "@shepherdjerred/ops-model/support/tsmc.ts";
import { inspectTsmcHistory } from "./store/tsmc-history.ts";
import { readTsmcHistory } from "./store/tsmc-snapshot.ts";

const maximumRequestBytes = 128 * 1024;
const inputFormat =
  "inspect <beta|prod> <server> <sqlite> or import <beta|prod> <server> <sqlite> <reviewed-digest> <support-origin> <receipt-file>";

function supportEndpoint(origin: string) {
  const url = new URL(origin);
  if (
    (url.protocol !== "http:" && url.protocol !== "https:") ||
    url.origin !== origin
  ) {
    throw new Error(
      "A Support origin with no path or user information is required",
    );
  }
  return new URL("/trpc/adapters.tsmcImport", url);
}

async function sendImport(origin: string, receiptFile: string, body: string) {
  const token = Bun.env["TSMC_SUPPORT_IMPORT_TOKEN"];
  if (token === undefined || token.length < 32) {
    throw new Error("The server-scoped TSMC_SUPPORT_IMPORT_TOKEN is required");
  }
  if (Buffer.byteLength(body) > maximumRequestBytes) {
    throw new Error(
      "The reviewed snapshot exceeds the Support ingress body limit",
    );
  }
  if (await Bun.file(receiptFile).exists()) {
    throw new Error("Use a new private destination for the import receipt");
  }
  const response = await fetch(supportEndpoint(origin), {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body,
    redirect: "error",
    signal: AbortSignal.timeout(65_000),
  });
  if (!response.ok)
    throw new Error(`Support returned HTTP ${String(response.status)}`);
  await writeFile(receiptFile, await response.text(), {
    flag: "wx",
    mode: 0o600,
  });
}

async function main(args: readonly string[]) {
  const [
    action,
    environment,
    server,
    file,
    reviewedDigest,
    origin,
    receiptFile,
  ] = args;
  if (file === undefined) throw new Error(inputFormat);
  const scope = TsmcHistoryScopeSchema.parse({ environment, server });
  const snapshot = readTsmcHistory(file, scope);
  const { digest, ticketCount } = inspectTsmcHistory(snapshot);
  const body = JSON.stringify({ snapshot, expectedDigest: digest });
  if (action === "inspect" && args.length === 4) {
    process.stdout.write(
      JSON.stringify({
        ...scope,
        digest,
        ticketCount,
        comments: snapshot.comments.length,
        triages: snapshot.triages.length,
        linkedDecisions: snapshot.decisions.length,
        requestBytes: Buffer.byteLength(body),
      }) + "\n",
    );
    return;
  }
  if (
    origin === undefined ||
    receiptFile === undefined ||
    action !== "import" ||
    args.length !== 7
  ) {
    throw new Error(inputFormat);
  }
  if (digest !== reviewedDigest)
    throw new Error("The SQLite data differs from the reviewed snapshot");
  await sendImport(origin, receiptFile, body);
  process.stdout.write(
    JSON.stringify({ ...scope, digest, ticketCount }) + "\n",
  );
}

if (import.meta.main) await main(Bun.argv.slice(2));
