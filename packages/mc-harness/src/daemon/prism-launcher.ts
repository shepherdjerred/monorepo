import { readFile, rm, stat } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import os from "node:os";
import path from "node:path";
import type { ClientLauncher } from "./client-launch.ts";
import { ownPrismGame } from "./prism-lifetime.ts";
import {
  AUTOMATED_CLIENT_OPTIONS_TXT,
  copyPrismDiagnostics,
  preparePrismInstance,
} from "./prism.ts";
import { stopPrism } from "./prism-process.ts";

export function caffeinateArgs(watchdogPid: number = process.pid): string[] {
  return ["/usr/bin/caffeinate", "-du", "-w", String(watchdogPid)];
}

async function prismLogOffset(logPath: string): Promise<number> {
  try {
    const info = await stat(logPath);
    return info.size;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT")
      return 0;
    throw error;
  }
}

export async function cleanupPrismCaptureInstance(options: {
  instanceDir: string;
  artifactsDir: string;
  completed: boolean;
  bootstrapPath?: string;
}): Promise<void> {
  if (!options.completed) {
    try {
      await copyPrismDiagnostics(
        options.instanceDir,
        path.join(options.artifactsDir, "prism-diagnostics"),
      );
    } catch {
      // Best-effort diagnostic archive before removing temporary instance.
    }
  }
  if (options.bootstrapPath !== undefined) {
    try {
      await stopPrism(options.bootstrapPath, 2000);
    } catch {
      // Best-effort process cleanup.
    }
  }
  await rm(options.instanceDir, { recursive: true, force: true });
}

/** Owns an isolated instance; account credentials stay inside Prism. */
export const prismLauncher: ClientLauncher = async (spec) => {
  if (process.platform !== "darwin")
    throw new Error("Authenticated capture currently requires macOS and Prism");
  const instances = path.join(
    os.homedir(),
    "Library/Application Support/PrismLauncher/instances",
  );
  const instanceName = `storm-capture-${randomUUID()}`;
  const instance = path.join(instances, instanceName);
  const privateDir = path.dirname(spec.bootstrapPath);
  const stagedMods = path.join(privateDir, "prism-mods");
  const gradleCacheDir = path.join(privateDir, "gradle-cache");
  const awake = Bun.spawn(caffeinateArgs(process.pid), {
    stdout: "ignore",
    stderr: "ignore",
    windowsHide: true,
  });
  try {
    const build = Bun.spawn(
      [
        "mise",
        "exec",
        "--",
        "gradle",
        "-p",
        path.join(spec.repoRoot, "packages/the-storm/client"),
        "--project-cache-dir",
        gradleCacheDir,
        "stagePrism",
        `-PprismModsDir=${stagedMods}`,
        "--console=plain",
        "--no-daemon",
      ],
      {
        stdout: Bun.file(spec.logPath),
        stderr: Bun.file(spec.logPath),
        env: {
          ...Bun.env,
          OP_SERVICE_ACCOUNT_TOKEN: undefined,
          MC_BRIDGE_TOKEN: undefined,
        },
        windowsHide: true,
      },
    );
    if ((await build.exited) !== 0)
      throw new Error(`Client build failed; inspect ${spec.logPath}`);
    await preparePrismInstance({
      root: path.dirname(instances),
      stagedMods,
      bootstrap: spec.bootstrapPath,
      instanceName,
    });
    const original = await readFile(
      path.join(instance, "instance.cfg"),
      "utf8",
    );
    const cfg = original
      .split("\n")
      .filter(
        (line) =>
          !/^(?:name|OverrideJavaArgs|JvmArgs|OverrideMemory|MinMemAlloc|MaxMemAlloc|LowMemWarning)=/u.test(
            line,
          ),
      )
      .join("\n");
    await Bun.write(
      path.join(instance, "instance.cfg"),
      cfg.replace(
        "[General]",
        `[General]\nname=Storm Capture\nOverrideMemory=true\nMinMemAlloc=512\nMaxMemAlloc=2048\nLowMemWarning=false\nOverrideJavaArgs=true\nJvmArgs=-Dstorm.client.session=${spec.bootstrapPath}`,
      ),
    );
    await Bun.write(
      path.join(instance, "minecraft/options.txt"),
      AUTOMATED_CLIENT_OPTIONS_TXT,
    );
    const prismLogPath = path.join(
      path.dirname(instances),
      "logs/PrismLauncher-0.log",
    );
    const launchOffset = await prismLogOffset(prismLogPath);
    const child = Bun.spawn(
      [
        "/Applications/Prism Launcher.app/Contents/MacOS/prismlauncher",
        "--launch",
        path.basename(instance),
        "--profile",
        spec.username,
      ],
      {
        stdout: Bun.file(spec.logPath),
        stderr: Bun.file(spec.logPath),
        stdin: "ignore",
        env: {
          ...Bun.env,
          OP_SERVICE_ACCOUNT_TOKEN: undefined,
          MC_BRIDGE_TOKEN: undefined,
        },
        windowsHide: true,
      },
    );
    return ownPrismGame(
      spec,
      {
        pid: child.pid,
        exited: child.exited,
        exitCode: () => child.exitCode,
        kill: (signal) => {
          child.kill(signal);
        },
      },
      async (completed) => {
        awake.kill();
        await cleanupPrismCaptureInstance({
          instanceDir: instance,
          artifactsDir: spec.bootstrap.artifacts,
          completed,
          bootstrapPath: spec.bootstrapPath,
        });
      },
      { prismLogPath, prismLogOffset: launchOffset },
    );
  } catch (error) {
    awake.kill();
    await cleanupPrismCaptureInstance({
      instanceDir: instance,
      artifactsDir: spec.bootstrap.artifacts,
      completed: false,
      bootstrapPath: spec.bootstrapPath,
    });
    throw error;
  }
};
