import { bunRunner } from "@shepherdjerred/native-release/runner";
import { signArtifact } from "@shepherdjerred/native-release/windows";
import { readProfile } from "./release-profile.ts";
import { copyFile, mkdir, rm, realpath, lstat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const cargoManifest = await Bun.file(path.join(root, "Cargo.toml")).text();
const version = /^version = "(\d+\.\d+\.\d+)"/m.exec(cargoManifest)?.[1];
if (version === undefined)
  throw new Error("Missing launcher workspace version");
const build = Bun.spawn(
  ["cargo", "build", "--release", "--locked", "--package", "glitter-boys-app"],
  { cwd: root, stdout: "inherit", stderr: "inherit", windowsHide: true },
);
if ((await build.exited) !== 0) throw new Error("Launcher build failed");
const target = path.resolve(root, Bun.env["CARGO_TARGET_DIR"] ?? "target");
const binary = path.join(target, "release", "glitter-boys.exe");
const profile = await readProfile(root);
if (profile.publisher !== null)
  await signArtifact(bunRunner, {
    file: binary,
    publisher: profile.publisher,
    cwd: root,
  });
const layout = path.join(root, "target", "package-layout");
// Only discard generated packaging output after proving its resolved location.
await mkdir(layout, { recursive: true });
if ((await realpath(layout)) !== path.resolve(layout))
  throw new Error("Packaging layout must not be redirected");
const versions = path.join(layout, "versions");
const existing = await lstat(versions).catch((error: unknown) => {
  if (error instanceof Error && "code" in error && error.code === "ENOENT")
    return null;
  throw error;
});
if (
  existing !== null &&
  (existing.isSymbolicLink() ||
    (await realpath(versions)) !== path.resolve(layout, "versions"))
)
  throw new Error("Packaging versions directory must not be redirected");
await rm(versions, { recursive: true, force: true });
const payload = path.join(versions, version);
await mkdir(payload, { recursive: true });
await copyFile(binary, path.join(payload, "glitter-boys.exe"));
await Bun.write(
  path.join(layout, "current.json"),
  JSON.stringify({
    schema: 1,
    version,
    previous: null,
    pending: false,
    attempted: false,
  }),
);
await Bun.write(
  Bun.stdout,
  `Prepared ${profile.publisher === null ? "unsigned preview" : "signed"} launcher ${version}\n`,
);
