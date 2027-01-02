import { createHash } from "node:crypto";
import path from "node:path";
import { awsStore } from "@shepherdjerred/mc-harness/capture/suite/aws-store.ts";
import { z } from "zod";

const keyPrefix = "the-storm/packs/sha256";
const publicBase = `https://public.sjer.red/${keyPrefix}`;
const directory = path.resolve(
  import.meta.dir,
  "../../plugin/modules/settings/build/storm-pack",
);

type WritePack = (key: string, bytes: Uint8Array) => Promise<void>;
type ReadPack = (url: string) => Promise<Response>;

function hash(bytes: Uint8Array, algorithm: "sha1" | "sha256"): string {
  return createHash(algorithm).update(bytes).digest("hex");
}

/** Compute the only acceptable URL locally. A build artifact cannot redirect a publish. */
export async function verifyPack(
  manifest: unknown,
  bytes: Uint8Array,
  read: ReadPack,
  write?: WritePack,
): Promise<string> {
  const sha256 = hash(bytes, "sha256");
  const name = `${sha256}.zip`;
  const url = `${publicBase}/${name}`;
  const descriptor = z.strictObject({
    id: z.uuid({ version: "v3" }),
    canvasVersion: z.string().regex(/^[a-f0-9]{40}$/u),
    sha1: z.literal(hash(bytes, "sha1")),
    sha256: z.literal(sha256),
    url: z.literal(url),
  });
  if (!descriptor.safeParse(manifest).success) {
    throw new Error("Rebuild the menu pack. Its ZIP and descriptor disagree.");
  }
  // awsStore uses If-None-Match: * and verifies existing bytes on a collision. Publishing
  // before probing the public URL avoids priming Cloudflare with a cached 404.
  if (write !== undefined) {
    await write(`${keyPrefix}/${name}`, bytes);
  }
  const response = await read(url);
  if (response.status !== 200) {
    await response.body?.cancel();
    throw new Error(`${url} returned HTTP ${response.status.toString()}`);
  }
  if (response.headers.get("Content-Type") !== "application/zip") {
    await response.body?.cancel();
    throw new Error(`${url} is not served as application/zip`);
  }
  const served = new Uint8Array(await response.arrayBuffer());
  if (served.length !== bytes.length || hash(served, "sha256") !== sha256) {
    throw new Error(`${url} serves different bytes. Refusing to overwrite it.`);
  }
  return url;
}

if (import.meta.main) {
  const mode = Bun.argv[2];
  if (mode !== "publish" && mode !== "verify") {
    throw new Error("Use bun run pack:verify or bun run pack:publish");
  }
  const manifest: unknown = await Bun.file(
    path.join(directory, "storm-menu.json"),
  ).json();
  const bytes = await Bun.file(path.join(directory, "storm-menu.zip")).bytes();
  const url = await verifyPack(
    manifest,
    bytes,
    (address) =>
      fetch(address, {
        redirect: "manual",
        signal: AbortSignal.timeout(30_000),
      }),
    mode === "publish" ? awsStore("public-sjer-red").write : undefined,
  );
  console.warn(
    `Verified menu pack (${bytes.length.toString()} bytes) at ${url}`,
  );
}
