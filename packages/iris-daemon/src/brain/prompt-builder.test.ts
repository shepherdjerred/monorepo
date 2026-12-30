import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { buildIrisSystemPrompt } from "#src/brain/prompt-builder.ts";
import { createFixtureStore, useTempDirFactory } from "#src/test-helpers.ts";

const makeTempDir = useTempDirFactory("iris-prompt-builder-");

describe("buildIrisSystemPrompt dynamic skill discovery", () => {
  test("lists built-in and local skills dynamically with local override precedence", async () => {
    const irisHome = await makeTempDir();
    const { config, store } = await createFixtureStore(irisHome);
    try {
      const home = store.getSession("home");
      if (home === null) throw new Error("Missing home session");

      const emptyPrompt = await buildIrisSystemPrompt({
        config,
        store,
        session: home,
        contextPath: "/tmp/context.json",
      });
      expect(emptyPrompt).toContain("configured Obsidian vaults");
      expect(emptyPrompt).toContain("no skill guides installed");

      const builtinDir = path.join(irisHome, "app", "skills");
      const localDir = path.join(irisHome, "skills");
      await mkdir(builtinDir, { recursive: true });
      await mkdir(localDir, { recursive: true });

      await writeFile(
        path.join(builtinDir, "alpha-builtin.md"),
        "# Alpha Built-In\n\nNeutral built-in playbook.\n",
        "utf8",
      );
      await writeFile(
        path.join(builtinDir, "shared-guide.md"),
        "# Shared Built-In\n\nDefault built-in guide.\n",
        "utf8",
      );
      await writeFile(
        path.join(localDir, "shared-guide.md"),
        "# Shared Override\n\nHost-local override guide.\n",
        "utf8",
      );
      await writeFile(
        path.join(localDir, "zeta-local.md"),
        "# Zeta Local\n\nPrivate host skill.\n",
        "utf8",
      );

      const prompt = await buildIrisSystemPrompt({
        config,
        store,
        session: home,
        contextPath: "/tmp/context.json",
      });

      expect(prompt).toContain(
        "`~/.iris/app/skills/alpha-builtin.md`: Neutral built-in playbook.",
      );
      expect(prompt).toContain(
        "`~/.iris/skills/shared-guide.md`: Host-local override guide.",
      );
      expect(prompt).not.toContain("Default built-in guide.");
      expect(prompt).toContain(
        "`~/.iris/skills/zeta-local.md`: Private host skill.",
      );
    } finally {
      store.close();
    }
  });
});
