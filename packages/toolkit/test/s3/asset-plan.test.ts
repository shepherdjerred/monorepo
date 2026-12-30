import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  assetCommand,
  planFile,
  type PlannedInput,
  renderPlannedGifs,
  resolveAssetProfile,
} from "#commands/pr/asset.ts";
import { AWS_CREDENTIAL_PROFILES } from "#commands/brokered/aws-credential.ts";
import { CREDENTIAL_REGISTRY } from "#lib/credential-registry.ts";
import { PUBLIC_HOST } from "#lib/s3/assets.ts";
import type { ObjectStore } from "#lib/s3/object-store.ts";
import { aggArgv, CastGifRenderError } from "#lib/s3/cast-gif.ts";

describe("planFile", () => {
  test("plans a cast, its player page, and its GIF preview", async () => {
    const plan = planFile(12, "/rec/demo.cast", "/scratch/0.gif");

    expect(
      plan.uploads.map(({ key, contentType, source }) => ({
        key,
        contentType,
        source,
      })),
    ).toEqual([
      {
        key: "pr/assets/12/demo.cast",
        contentType: "application/x-asciicast",
        source: "/rec/demo.cast",
      },
      {
        key: "pr/assets/12/demo.cast.html",
        contentType: "text/html; charset=utf-8",
        source: "/rec/demo.cast (generated player page)",
      },
      {
        key: "pr/assets/12/demo.cast.gif",
        contentType: "image/gif",
        source: "/rec/demo.cast (generated GIF preview)",
      },
    ]);
    expect(plan.gifRenders).toEqual([
      { castPath: "/rec/demo.cast", gifPath: "/scratch/0.gif" },
    ]);
    // The bare URL stays the interactive player page.
    expect(plan.url).toBe(`${PUBLIC_HOST}/pr/assets/12/demo.cast.html`);
    expect(plan.markdown).toBe(
      `[![demo.cast (terminal recording)](${PUBLIC_HOST}/pr/assets/12/demo.cast.gif)](${PUBLIC_HOST}/pr/assets/12/demo.cast.html)`,
    );
  });

  test("uploads the GIF bytes the renderer wrote", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "asset-plan-test-"));
    try {
      const gifPath = path.join(dir, "0.gif");
      const plan = planFile(1, "demo.cast", gifPath);
      await writeFile(gifPath, "GIF89a");
      const gifUpload = plan.uploads.find((upload) =>
        upload.key.endsWith(".gif"),
      );
      expect(new TextDecoder().decode(await gifUpload?.body())).toBe("GIF89a");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("plans no GIF render for non-cast files", () => {
    const plan = planFile(3, "/shots/after.png", "/scratch/0.gif");
    expect(plan.uploads.map((upload) => upload.key)).toEqual([
      "pr/assets/3/after.png",
    ]);
    expect(plan.gifRenders).toEqual([]);
    expect(plan.markdown).toBe(
      `![after.png](${PUBLIC_HOST}/pr/assets/3/after.png)`,
    );
  });
});

describe("renderPlannedGifs", () => {
  const inputs: PlannedInput[] = [
    planFile(1, "a.cast", "/scratch/0.gif"),
    planFile(1, "b.png", "/scratch/1.gif"),
    planFile(1, "c.cast", "/scratch/2.gif"),
  ];

  test("renders every planned cast in argument order", async () => {
    const calls: string[][] = [];
    await renderPlannedGifs(inputs, (castPath, gifPath) => {
      calls.push([castPath, gifPath]);
      return Promise.resolve();
    });
    expect(calls).toEqual([
      ["a.cast", "/scratch/0.gif"],
      ["c.cast", "/scratch/2.gif"],
    ]);
  });

  test("stops at the first render failure", async () => {
    const renderer = vi.fn((castPath: string) =>
      Promise.reject(new CastGifRenderError(castPath, "boom")),
    );
    await expect(renderPlannedGifs(inputs, renderer)).rejects.toThrow(
      "could not render a GIF from 'a.cast' with agg: boom",
    );
    expect(renderer).toHaveBeenCalledTimes(1);
  });
});

describe("aggArgv", () => {
  test("passes the cast and output paths as separate argv entries", () => {
    expect(aggArgv("/bin/agg", "my demo.cast", "/tmp/out 0.gif")).toEqual([
      "/bin/agg",
      "--quiet",
      "--idle-time-limit",
      "2",
      "--last-frame-duration",
      "4",
      "my demo.cast",
      "/tmp/out 0.gif",
    ]);
  });
});

describe("assetCommand GIF rendering", () => {
  let dir: string;
  let castPath: string;

  beforeEach(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), "asset-command-test-"));
    castPath = path.join(dir, "demo.cast");
    await writeFile(castPath, '{"version":2,"width":80,"height":24}\n');
  });

  afterEach(async () => {
    process.exitCode = undefined;
    vi.restoreAllMocks();
    await rm(dir, { recursive: true, force: true });
  });

  test("a failed render exits 1 before any upload and cleans up", async () => {
    const errors: string[] = [];
    vi.spyOn(console, "error").mockImplementation((message: unknown) => {
      errors.push(String(message));
    });
    const log = vi.spyOn(console, "log").mockImplementation(() => {
      /* no output expected */
    });
    let renderedGifPath: string | undefined;

    await assetCommand("7", [castPath], { markdown: true }, (cast, gif) => {
      renderedGifPath = gif;
      return Promise.reject(
        new CastGifRenderError(cast, "agg is not installed or not on PATH"),
      );
    });

    expect(process.exitCode).toBe(1);
    expect(errors[0]).toBe(
      `Error: could not render a GIF from '${castPath}' with agg: agg is not installed or not on PATH`,
    );
    expect(errors[1]).toContain("brew install agg");
    expect(errors[1]).toContain("Nothing was uploaded.");
    expect(errors).toHaveLength(2);
    expect(log).not.toHaveBeenCalled();
    expect(renderedGifPath).toBeDefined();
    await expect(
      stat(path.dirname(renderedGifPath ?? "")),
    ).rejects.toMatchObject({ code: "ENOENT" });
  });

  test("an unexpected renderer error propagates", async () => {
    await expect(
      assetCommand("7", [castPath], {}, () =>
        Promise.reject(new Error("unexpected")),
      ),
    ).rejects.toThrow("unexpected");
  });

  test("infers the open PR number when the first positional is a file path", async () => {
    const errors: string[] = [];
    vi.spyOn(console, "error").mockImplementation((message: unknown) => {
      errors.push(String(message));
    });
    const resolvePr = vi.fn(() => Promise.resolve(42));

    await assetCommand(castPath, [], { markdown: true, resolvePr }, (cast) =>
      Promise.reject(new CastGifRenderError(cast, "stop before S3")),
    );

    expect(resolvePr).toHaveBeenCalledTimes(1);
    expect(process.exitCode).toBe(1);
    expect(errors[0]).toContain("stop before S3");
  });

  test("guides the caller to submit a draft PR when branch PR inference fails", async () => {
    const errors: string[] = [];
    vi.spyOn(console, "error").mockImplementation((message: unknown) => {
      errors.push(String(message));
    });

    await assetCommand(castPath, [], {
      resolvePr: () => Promise.reject(new Error("no PR")),
    });

    expect(process.exitCode).toBe(1);
    expect(errors[0]).toContain("toolkit git-spice branch submit --draft");
  });
});

function unusedMultipart(): Promise<never> {
  return Promise.reject(new Error("multipart is not used here"));
}

describe("assetCommand uploads", () => {
  let dir: string;
  let sent: {
    bucket: string;
    key: string;
    contentType: string;
    cacheControl?: string | undefined;
  }[];
  let profiles: string[];
  let lines: string[];
  let errors: string[];

  const createClient = (profile: string): Promise<ObjectStore> => {
    profiles.push(profile);
    return Promise.resolve({
      put: (params) => {
        sent.push(params);
        return Promise.resolve();
      },
      createMultipart: unusedMultipart,
      uploadPart: unusedMultipart,
      completeMultipart: unusedMultipart,
      abortMultipart: unusedMultipart,
    });
  };

  beforeEach(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), "asset-upload-test-"));
    sent = [];
    profiles = [];
    lines = [];
    errors = [];
    vi.stubEnv("AWS_PROFILE", "");
    vi.stubEnv("AWS_ACCESS_KEY_ID", "");
    vi.spyOn(console, "log").mockImplementation((message: unknown) => {
      lines.push(String(message));
    });
    vi.spyOn(console, "error").mockImplementation((message: unknown) => {
      errors.push(String(message));
    });
  });

  afterEach(async () => {
    process.exitCode = undefined;
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    await rm(dir, { recursive: true, force: true });
  });

  test("uploads to the public bucket under pr/assets, with no Cache-Control, on agent-share", async () => {
    const png = path.join(dir, "after.png");
    await writeFile(png, "png");
    await assetCommand("9", [png], { markdown: false, createClient });

    expect(profiles).toEqual(["agent-share"]);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      bucket: "public-sjer-red",
      key: "pr/assets/9/after.png",
      contentType: "image/png",
    });
    expect(sent[0]?.cacheControl).toBeUndefined();
    expect(lines).toEqual([`${PUBLIC_HOST}/pr/assets/9/after.png`]);
    expect(errors).toEqual([
      "Note: uploading to world-readable public.sjer.red — ensure files contain no secrets or live personal data.",
    ]);
  });

  test("an explicit --profile wins over the default", async () => {
    const png = path.join(dir, "after.png");
    await writeFile(png, "png");
    await assetCommand("9", [png], { profile: "seaweedfs", createClient });
    expect(profiles).toEqual(["seaweedfs"]);
  });

  test("a demo directory needs index.html and uploads under its name", async () => {
    const site = path.join(dir, "demo");
    await mkdir(site);
    await writeFile(path.join(site, "index.html"), "<p>");
    await writeFile(path.join(site, "app.js"), "1");
    await assetCommand("9", [site], { markdown: true, createClient });
    expect(sent.map((put) => put.key)).toEqual([
      "pr/assets/9/demo/app.js",
      "pr/assets/9/demo/index.html",
    ]);
    expect(lines).toEqual([
      `[demo (demo site)](${PUBLIC_HOST}/pr/assets/9/demo/index.html)`,
    ]);
    expect(errors).toEqual([
      "Note: uploading to world-readable public.sjer.red — ensure files contain no secrets or live personal data.",
    ]);
  });

  test("a directory without index.html still exits 1 without emitting upload notice", async () => {
    const site = path.join(dir, "bare");
    await mkdir(site);
    await writeFile(path.join(site, "a.txt"), "x");
    await assetCommand("9", [site], { createClient });
    expect(process.exitCode).toBe(1);
    expect(sent).toEqual([]);
    expect(lines).toEqual([]);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("has no root index.html");
    expect(errors.join("\n")).not.toContain(
      "uploading to world-readable public.sjer.red",
    );
  });
});

describe("agent-share credentials", () => {
  test("the aws credential profile maps to registered, op-backed keys", () => {
    const names = AWS_CREDENTIAL_PROFILES.get("agent-share");
    expect(names).toEqual({
      accessKeyId: "AGENT_SHARE_S3_ACCESS_KEY_ID",
      secretAccessKey: "AGENT_SHARE_S3_SECRET_ACCESS_KEY",
    });
    expect(CREDENTIAL_REGISTRY["AGENT_SHARE_S3_ACCESS_KEY_ID"]?.source).toEqual(
      {
        kind: "op",
        ref: "op://v64ocnykdqju4ui6j6pua56xw4/agent-share-seaweedfs/access-key-id",
      },
    );
    expect(
      CREDENTIAL_REGISTRY["AGENT_SHARE_S3_SECRET_ACCESS_KEY"]?.source,
    ).toEqual({
      kind: "op",
      ref: "op://v64ocnykdqju4ui6j6pua56xw4/agent-share-seaweedfs/secret-access-key",
    });
  });
});

describe("resolveAssetProfile", () => {
  test("defaults to agent-share when no profile or static AWS key is set", () => {
    expect(resolveAssetProfile(undefined, {})).toBe("agent-share");
    expect(
      resolveAssetProfile("", { AWS_PROFILE: "", AWS_ACCESS_KEY_ID: "" }),
    ).toBe("agent-share");
  });

  test("prefers explicit --profile over AWS_PROFILE and AWS_ACCESS_KEY_ID", () => {
    expect(
      resolveAssetProfile("custom", {
        AWS_PROFILE: "other",
        AWS_ACCESS_KEY_ID: "AKIAEXAMPLE",
      }),
    ).toBe("custom");
  });

  test("uses AWS_PROFILE when --profile is omitted", () => {
    expect(
      resolveAssetProfile(undefined, {
        AWS_PROFILE: "env-profile",
        AWS_ACCESS_KEY_ID: "AKIAEXAMPLE",
      }),
    ).toBe("env-profile");
  });

  test("returns undefined when AWS_ACCESS_KEY_ID is set without a profile", () => {
    expect(
      resolveAssetProfile(undefined, { AWS_ACCESS_KEY_ID: "AKIAEXAMPLE" }),
    ).toBeUndefined();
  });
});
