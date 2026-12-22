import { expect, onTestFinished, test } from "vitest";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import nodePath from "node:path";
import { scanUsage } from "#scripts/model-version-scanner/usage.ts";

const old = "gpt-5.6-luna";
const latest = "gpt-6-luna";
const upgrades = {
  [old]: {
    to: latest,
    canEdit: true,
    reason: "Same tier and supported routes.",
  },
};
const config = "packages/dotfiles/private_dot_codex/private_config.toml";

function git(repo: string, ...args: string[]): void {
  const result = Bun.spawnSync(["git", ...args], {
    cwd: repo,
    stderr: "pipe",
    windowsHide: true,
  });
  if (result.exitCode !== 0) throw new Error(result.stderr.toString());
}

async function write(
  repo: string,
  filePath: string,
  content: string | Uint8Array,
): Promise<void> {
  const file = nodePath.join(repo, filePath);
  await mkdir(nodePath.dirname(file), { recursive: true });
  await writeFile(file, content);
}

test("scans tracked text outside the root archive and applies only the verified scalar", async () => {
  const repo = await mkdtemp(nodePath.join(tmpdir(), "model-scanner-usage-"));
  onTestFinished(() => rm(repo, { recursive: true, force: true }));
  git(repo, "init", "-q");
  const assignment = `model = "${old}"`;
  await write(
    repo,
    config,
    `${assignment} # Previously ${old}\r\n[tui]\r\n${assignment}\r\n`,
  );
  await write(repo, "sandbox/archive/skip.toml", assignment);
  await write(repo, "sandbox/archive-sibling/scan.toml", assignment);
  await write(repo, "packages/example/sandbox/archive/scan.toml", assignment);
  await write(repo, "docs/history.md", `Model was ${old}.`);
  await write(repo, "fixtures/run.json", JSON.stringify({ model: old }));
  await write(repo, "src/fixtures-agent.ts", `const model = '${old}';`);
  await write(
    repo,
    "labels.rs",
    'assert_eq!(label, "Model: GPT-6 Luna · High");',
  );
  await write(
    repo,
    "generic.txt",
    "This container uses the o1 complexity constant.\nMental model: container queries scope layout.",
  );
  await write(
    repo,
    "src.ts",
    `llm.languageModel(options.model);\nllm.languageModel("${old}");`,
  );
  await write(repo, ".env", `MODEL=gpt-7-neptune\n`);
  await write(
    repo,
    "binary",
    Uint8Array.from([0, ...new TextEncoder().encode(assignment)]),
  );
  await symlink("binary", nodePath.join(repo, "link"));
  git(repo, "add", "--all");
  await write(repo, "untracked.toml", assignment);

  const result = await scanUsage(
    repo,
    [old, latest, "gpt-7-neptune", "container", "o1"],
    upgrades,
    [old, latest],
  );
  expect(result.scannedFiles).toBe(10);
  expect(result.edits).toEqual([
    {
      path: config,
      before: `${assignment} # Previously ${old}\r\n[tui]\r\n${assignment}\r\n`,
      after: `model = "${latest}" # Previously ${old}\r\n[tui]\r\n${assignment}\r\n`,
    },
  ]);
  expect(result.findings).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        kind: "upgrade",
        path: config,
        line: 1,
        replacement: latest,
      }),
      expect.objectContaining({ kind: "historical", path: "docs/history.md" }),
      expect.objectContaining({
        kind: "historical",
        path: "fixtures/run.json",
      }),
      expect.objectContaining({
        kind: "historical",
        path: "src/fixtures-agent.ts",
      }),
      expect.objectContaining({ path: "sandbox/archive-sibling/scan.toml" }),
      expect.objectContaining({
        path: "packages/example/sandbox/archive/scan.toml",
      }),
      expect.objectContaining({
        kind: "review-usage",
        path: "src.ts",
        line: 2,
      }),
      expect.objectContaining({
        kind: "unresolved-usage",
        path: "src.ts",
        line: 1,
      }),
      expect.objectContaining({
        kind: "uncataloged-id",
        path: ".env",
        model: "gpt-7-neptune",
      }),
    ]),
  );
  expect(
    result.findings.some(({ path }) =>
      [
        "binary",
        "link",
        "untracked.toml",
        "sandbox/archive/skip.toml",
        "generic.txt",
        "labels.rs",
      ].includes(path),
    ),
  ).toBe(false);
});

test("leaves incompatible, pinned and multiline-looking assignments for review", async () => {
  const repo = await mkdtemp(nodePath.join(tmpdir(), "model-scanner-pin-"));
  onTestFinished(() => rm(repo, { recursive: true, force: true }));
  git(repo, "init", "-q");
  const assignment = `model = '${old}'\n`;
  const multiline = "packages/dotfiles/private_dot_codex/agents/multiline.toml";
  const expired = "packages/dotfiles/private_dot_codex/agents/expired.toml";
  await write(repo, config, assignment);
  await write(repo, multiline, `description = '''\n${assignment}'''\n`);
  await write(repo, expired, assignment);
  await write(
    repo,
    ".model-version-scanner.json",
    JSON.stringify({
      pins: [
        {
          path: config,
          id: old,
          reason: "Verified exception",
          expiresAt: "9999-01-01",
        },
        {
          path: expired,
          id: old,
          reason: "Old exception",
          expiresAt: "2000-01-01",
        },
      ],
    }),
  );
  git(repo, "add", "--all");

  const result = await scanUsage(repo, [old, latest], {
    [old]: {
      to: latest,
      canEdit: false,
      reason: "The replacement lacks the SDK route.",
    },
  });
  expect(result.edits).toEqual([]);
  expect(result.findings).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ path: config, kind: "pinned" }),
      expect.objectContaining({ path: expired, kind: "expired-pin" }),
      expect.objectContaining({
        path: expired,
        kind: "review-usage",
        reason: "The replacement lacks the SDK route.",
      }),
    ]),
  );
  const compatible = await scanUsage(repo, [old, latest], upgrades);
  expect(compatible.edits.map(({ path }) => path)).toEqual([expired]);
});

test("requires built-in Codex routing for an automatic edit", async () => {
  const repo = await mkdtemp(nodePath.join(tmpdir(), "model-scanner-codex-"));
  onTestFinished(() => rm(repo, { recursive: true, force: true }));
  git(repo, "init", "-q");
  const assignment = `model = "${old}"\n`;
  const agentDir = "packages/dotfiles/private_dot_codex/agents";
  const native = `${agentDir}/native.toml`;
  const guarded = [
    ["proxy.toml", 'model_provider = "company-proxy"'],
    ["endpoint.toml", 'openai_base_url = "alternate-endpoint"'],
    ["chatgpt-endpoint.toml", 'chatgpt_base_url = "alternate-endpoint"'],
    [
      "redefined-openai.toml",
      'model_provider = "openai"\n[model_providers.openai]\nbase_url = "alternate-endpoint"',
    ],
    [
      "profile.toml",
      'profile = "custom"\n[profiles.custom]\nmodel_provider = "company-proxy"',
    ],
    ["profiles.toml", '[profiles.custom]\nmodel_provider = "company-proxy"'],
    ["custom-catalog.toml", 'model_catalog_json = "shared-models.json"'],
    ["invalid.toml", "model_provider ="],
  ] as const;
  await write(repo, config, assignment);
  await write(repo, native, `${assignment}model_provider = "openai"`);
  for (const [name, override] of guarded) {
    await write(repo, `${agentDir}/${name}`, assignment + override);
  }
  git(repo, "add", "--all");

  const result = await scanUsage(repo, [old, latest], upgrades);
  expect(result.edits.map(({ path }) => path)).toEqual([native, config]);
  for (const [name] of guarded) {
    expect(result.findings).toContainEqual(
      expect.objectContaining({
        path: `${agentDir}/${name}`,
        kind: "review-usage",
      }),
    );
  }

  await write(
    repo,
    config,
    `${assignment}openai_base_url = "alternate-endpoint"`,
  );
  const inheritedOverride = await scanUsage(repo, [old, latest], upgrades);
  expect(inheritedOverride.edits).toEqual([]);
  expect(inheritedOverride.findings).toContainEqual(
    expect.objectContaining({ path: native, kind: "review-usage" }),
  );
});

test("finds operational model selectors across line breaks and keeps historical lookups informational", async () => {
  const repo = await mkdtemp(nodePath.join(tmpdir(), "model-scanner-context-"));
  onTestFinished(() => rm(repo, { recursive: true, force: true }));
  git(repo, "init", "-q");
  const unknown = "gpt-7-neptune";
  const alias = `${old}-xhigh`;
  const historical =
    "packages/toolkit/src/lib/history/sources/antigravity/antigravity-models.ts";
  const launcher = "packages/toolkit/src/lib/incidents/launch-spec.ts";
  const instructions = ".agents/skills/model-operator/SKILL.md";
  await write(
    repo,
    "src/default.ts",
    `const DEFAULT_MODEL: string =\n  "${unknown}";`,
  );
  await write(
    repo,
    "src/dynamic.ts",
    "openai(config.model);\nruntime.languageModel(`gpt-${version}`);",
  );
  await write(repo, launcher, `const args = ["--model",\n  "${alias}"];`);
  await write(
    repo,
    "src/unfamiliar.ts",
    'invoke({ model: "experimental-sunburst-v2" });',
  );
  await write(
    repo,
    "src/prose.ts",
    'const label = "experimental-sunburst-v2";',
  );
  await write(
    repo,
    historical,
    `export const displayNames = { "${old}": "Old trace label" };`,
  );
  await write(
    repo,
    instructions,
    `Use --model ${old}.\n\nEarlier releases used ${old}.\n`,
  );
  git(repo, "add", "--all");

  const result = await scanUsage(
    repo,
    [old, latest, "experimental-sunburst-v2"],
    upgrades,
    [old, latest],
  );
  expect(result.edits).toEqual([]);
  expect(result.findings).toEqual([
    expect.objectContaining({
      path: instructions,
      line: 1,
      kind: "review-usage",
    }),
    expect.objectContaining({
      path: instructions,
      line: 3,
      kind: "historical",
    }),
    expect.objectContaining({ path: historical, kind: "historical" }),
    expect.objectContaining({
      path: launcher,
      line: 2,
      model: alias,
      kind: "review-usage",
      replacement: latest,
    }),
    expect.objectContaining({
      path: "src/default.ts",
      line: 2,
      model: unknown,
      kind: "uncataloged-id",
    }),
    expect.objectContaining({
      path: "src/dynamic.ts",
      line: 1,
      kind: "unresolved-usage",
    }),
    expect.objectContaining({
      path: "src/dynamic.ts",
      line: 2,
      kind: "unresolved-usage",
    }),
    expect.objectContaining({
      path: "src/unfamiliar.ts",
      kind: "uncataloged-id",
      model: "experimental-sunburst-v2",
    }),
  ]);
});
