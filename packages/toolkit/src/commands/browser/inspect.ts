import { mkdir } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { ColorSchemeSchema } from "@shepherdjerred/browser/contract";
import { getBrowserClient } from "#lib/browser/spawn.ts";
import {
  LoadStateSchema,
  parseViewport,
  printOut,
  requireTabId,
} from "./helpers.ts";

export async function handleReadVerb(
  verb: "text" | "html" | "url" | "console" | "errors",
  args: string[],
): Promise<void> {
  const { values } = parseArgs({
    args,
    options: {
      tab: { type: "string" },
      "max-chars": { type: "string" },
      clear: { type: "boolean", default: false },
      json: { type: "boolean", default: false },
    },
  });
  const tabId = requireTabId(values.tab);
  const client = await getBrowserClient();
  switch (verb) {
    case "text": {
      const res = await client.tabs.text.query({
        tabId,
        maxChars:
          values["max-chars"] === undefined
            ? undefined
            : Number(values["max-chars"]),
      });
      printOut(res, values.json, res.text);
      return;
    }
    case "html": {
      const res = await client.tabs.html.query({ tabId });
      printOut(res, values.json, res.html);
      return;
    }
    case "url": {
      const res = await client.tabs.url.query({ tabId });
      printOut(res, values.json, res.url);
      return;
    }
    case "console": {
      const entries = await client.tabs.console.query({
        tabId,
        clear: values.clear,
      });
      printOut(
        entries,
        values.json,
        entries.map((e) => `[${e.level}] ${e.text}`).join("\n"),
      );
      return;
    }
    case "errors": {
      const entries = await client.tabs.errors.query({
        tabId,
        clear: values.clear,
      });
      printOut(
        entries,
        values.json,
        entries.map((e) => `${e.timestamp} ${e.message}`).join("\n"),
      );
      return;
    }
  }
}

export async function handleNetworkSubcommand(args: string[]): Promise<void> {
  const { values } = parseArgs({
    args,
    options: {
      tab: { type: "string" },
      filter: { type: "string" },
      method: { type: "string" },
      status: { type: "string" },
      limit: { type: "string" },
      clear: { type: "boolean", default: false },
      json: { type: "boolean", default: false },
    },
  });
  const client = await getBrowserClient();
  const entries = await client.tabs.network.query({
    tabId: requireTabId(values.tab),
    urlContains: values.filter,
    method: values.method,
    status: values.status === undefined ? undefined : Number(values.status),
    limit: values.limit === undefined ? 100 : Number(values.limit),
    clear: values.clear,
  });
  printOut(
    entries,
    values.json,
    entries
      .map(
        (e) =>
          `${String(e.status ?? "-")} ${e.method} [${e.resourceType}] ${e.url}`,
      )
      .join("\n"),
  );
}

export async function handleFrameSubcommand(args: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      tab: { type: "string" },
      json: { type: "boolean", default: false },
    },
  });
  const target = positionals[0];
  if (target === undefined) {
    throw new Error(
      "Usage: toolkit browser frame --tab <id> <main|ref|name-or-url>",
    );
  }
  const client = await getBrowserClient();
  const res = await client.tabs.frame.mutate({
    tabId: requireTabId(values.tab),
    target,
  });
  printOut(res, values.json, `frame: ${res.frameUrl}`);
}

export async function handleEmulationSubcommand(args: string[]): Promise<void> {
  const { values } = parseArgs({
    args,
    options: {
      tab: { type: "string" },
      viewport: { type: "string" },
      theme: { type: "string" },
      json: { type: "boolean", default: false },
    },
  });
  const client = await getBrowserClient();
  const res = await client.tabs.emulation.mutate({
    tabId: requireTabId(values.tab),
    viewport: parseViewport(values.viewport),
    colorScheme:
      values.theme === undefined
        ? undefined
        : ColorSchemeSchema.parse(values.theme),
  });
  printOut(res, values.json, "emulation updated");
}

export async function handleWaitSubcommand(args: string[]): Promise<void> {
  const { values } = parseArgs({
    args,
    options: {
      tab: { type: "string" },
      selector: { type: "string" },
      load: { type: "string" },
      timeout: { type: "string" },
      json: { type: "boolean", default: false },
    },
  });
  const client = await getBrowserClient();
  const res = await client.tabs.wait.mutate({
    tabId: requireTabId(values.tab),
    selector: values.selector,
    loadState:
      values.load === undefined
        ? undefined
        : LoadStateSchema.parse(values.load),
    timeoutMs: values.timeout === undefined ? 15_000 : Number(values.timeout),
  });
  printOut(res, values.json, "wait ok");
}

export async function handleEvalSubcommand(args: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      tab: { type: "string" },
      timeout: { type: "string" },
      json: { type: "boolean", default: false },
    },
  });
  const expression = positionals[0];
  if (expression === undefined) {
    throw new Error("Usage: toolkit browser eval --tab <id> <expression>");
  }
  const client = await getBrowserClient();
  const res = await client.tabs.evaluate.mutate({
    tabId: requireTabId(values.tab),
    expression,
    timeoutMs: values.timeout === undefined ? 15_000 : Number(values.timeout),
  });
  printOut(res, values.json, JSON.stringify(res.result, null, 2));
}

export async function handleScreenshotSubcommand(
  args: string[],
): Promise<void> {
  const { values } = parseArgs({
    args,
    options: {
      tab: { type: "string" },
      out: { type: "string", short: "o" },
      full: { type: "boolean", default: false },
      selector: { type: "string" },
      ref: { type: "string" },
      format: { type: "string", default: "png" },
      quality: { type: "string" },
      json: { type: "boolean", default: false },
    },
  });
  const outPath = values.out;
  if (outPath === undefined) {
    throw new Error("Usage: toolkit browser screenshot --tab <id> -o <path>");
  }
  const client = await getBrowserClient();
  const shot = await client.tabs.screenshot.mutate({
    tabId: requireTabId(values.tab),
    fullPage: values.full,
    selector: values.selector,
    ref: values.ref,
    format: values.format === "jpeg" ? "jpeg" : "png",
    quality: values.quality === undefined ? undefined : Number(values.quality),
    timeoutMs: 20_000,
  });
  await mkdir(path.dirname(path.resolve(outPath)), { recursive: true });
  await Bun.write(outPath, Buffer.from(shot.dataBase64, "base64"));
  printOut(
    { path: outPath, width: shot.width, height: shot.height },
    values.json,
    `${outPath} (${String(shot.width)}x${String(shot.height)})`,
  );
}

export async function handleCaptureSubcommand(args: string[]): Promise<void> {
  const { values } = parseArgs({
    args,
    options: {
      tab: { type: "string" },
      out: { type: "string", short: "o" },
      full: { type: "boolean", default: false },
      interactive: { type: "boolean", short: "i", default: false },
      json: { type: "boolean", default: false },
    },
  });
  const outDir = values.out;
  if (outDir === undefined) {
    throw new Error("Usage: toolkit browser capture --tab <id> -o <dir>");
  }
  const tabId = requireTabId(values.tab);
  const client = await getBrowserClient();
  const [shot, snap] = await Promise.all([
    client.tabs.screenshot.mutate({
      tabId,
      fullPage: values.full,
      format: "png",
      timeoutMs: 20_000,
    }),
    client.tabs.snapshot.mutate({
      tabId,
      interactive: values.interactive,
      diff: false,
      maxChars: 32_000,
    }),
  ]);
  await mkdir(outDir, { recursive: true });
  const shotPath = path.join(outDir, "screenshot.png");
  const snapTextPath = path.join(outDir, "snapshot.txt");
  const snapJsonPath = path.join(outDir, "snapshot.json");
  await Promise.all([
    Bun.write(shotPath, Buffer.from(shot.dataBase64, "base64")),
    Bun.write(snapTextPath, `${snap.text}\n`),
    Bun.write(snapJsonPath, `${JSON.stringify(snap, null, 2)}\n`),
  ]);
  printOut(
    {
      dir: outDir,
      screenshot: shotPath,
      snapshotText: snapTextPath,
      snapshotJson: snapJsonPath,
      width: shot.width,
      height: shot.height,
    },
    values.json,
    `Captured ${shotPath} (${String(shot.width)}x${String(shot.height)}) + ${snapTextPath}`,
  );
}

export async function handleRecordSubcommand(args: string[]): Promise<void> {
  if (args[0] !== "save") {
    throw new Error(
      "Usage: toolkit browser record save --tab <id> -o <file.webm> (create session with --record-video first)",
    );
  }
  const { values } = parseArgs({
    args: args.slice(1),
    options: {
      tab: { type: "string" },
      out: { type: "string", short: "o" },
      json: { type: "boolean", default: false },
    },
  });
  const client = await getBrowserClient();
  const res = await client.tabs.saveVideo.mutate({
    tabId: requireTabId(values.tab),
  });
  if (res.videoPath === null) {
    throw new Error(
      "No recording attached to this tab. Start the session with `toolkit browser session create --record-video`.",
    );
  }
  if (values.out !== undefined) {
    await mkdir(path.dirname(path.resolve(values.out)), { recursive: true });
    await Bun.write(values.out, Bun.file(res.videoPath));
  }
  const finalPath = values.out ?? res.videoPath;
  printOut({ path: finalPath }, values.json, finalPath);
}
