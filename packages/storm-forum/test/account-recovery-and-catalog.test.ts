import path from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";

const AddonSchema = z.object({ version_id: z.number() });
const packageRoot = path.resolve(import.meta.dirname, "..");

const addonFile = (relativePath: string): Promise<string> =>
  Bun.file(
    new URL(`../addon/Storm/Forum/${relativePath}`, import.meta.url),
  ).text();

/**
 * Evaluates the storm_account_recovery template's visitor/recovery-forum branches
 * to verify what markup is emitted when the recovery forum exists vs. is deleted.
 */
function renderAccountRecoveryLinks(
  templateBody: string,
  state: {
    archived: boolean;
    visitorUserId: number;
    recoveryForumUrl: string | null;
  },
): string {
  if (!state.archived) {
    return "";
  }
  const match =
    /<xf:if is="\$xf\.visitor\.user_id">([\s\S]*?)<xf:else \/>([\s\S]*?)<\/xf:if>/u.exec(
      templateBody,
    );
  if (match === null) {
    throw new Error("Expected visitor branch in storm_account_recovery");
  }
  const [, loggedInBranch = "", guestBranch = ""] = match;
  if (state.visitorUserId <= 0) {
    return guestBranch.replace(
      "{{ link('register') }}",
      "https://forum.test/register",
    );
  }
  const forumGuard =
    /<xf:if is="\$stormRecoveryForum">([\s\S]*?)<\/xf:if>/u.exec(
      loggedInBranch,
    );
  if (forumGuard === null) {
    return loggedInBranch.replace(
      "{{ link('forums', $stormRecoveryForum) }}",
      state.recoveryForumUrl ?? "https://forum.test/forums/",
    );
  }
  if (state.recoveryForumUrl === null) {
    return "";
  }
  return (forumGuard[1] ?? "").replace(
    "{{ link('forums', $stormRecoveryForum) }}",
    state.recoveryForumUrl,
  );
}

describe("storm_account_recovery template", () => {
  it("renders the recovery link when the recovery forum exists and hides it cleanly when deleted", async () => {
    const [templates, addon] = await Promise.all([
      addonFile("_data/templates.xml"),
      addonFile("addon.json"),
    ]);

    const template =
      /<template type="public" title="storm_account_recovery" version_id="(\d+)"[^>]*><!\[CDATA\[([\s\S]*?)\]\]><\/template>/u.exec(
        templates,
      );
    expect(template).not.toBeNull();
    const [, versionId, body = ""] = template ?? [];

    expect(body).toContain('<xf:if is="$stormRecoveryForum">');
    expect(Number(versionId)).toBeLessThanOrEqual(
      AddonSchema.parse(JSON.parse(addon)).version_id,
    );

    // Existing recovery forum: logged-in visitor sees valid recovery link.
    const withForum = renderAccountRecoveryLinks(body, {
      archived: true,
      visitorUserId: 42,
      recoveryForumUrl: "https://forum.test/forums/10",
    });
    expect(withForum).toContain('href="https://forum.test/forums/10"');
    expect(withForum).toContain("Request account recovery");

    // Deleted recovery forum: logged-in visitor sees NO dead link and NO guest register button.
    const withoutForum = renderAccountRecoveryLinks(body, {
      archived: true,
      visitorUserId: 42,
      recoveryForumUrl: null,
    });
    expect(withoutForum).toBe("");
    expect(withoutForum).not.toContain("<a ");

    // Guest visitor: still sees the registration link.
    const guest = renderAccountRecoveryLinks(body, {
      archived: true,
      visitorUserId: 0,
      recoveryForumUrl: null,
    });
    expect(guest).toContain('href="https://forum.test/register"');
    expect(guest).toContain("Register to recover your account");
  });
});

describe("PHP recovery forum and deeper theme catalog validation", () => {
  it("passes recovery-and-catalog.php under frankenphp", async () => {
    const which = Bun.spawn(["mise", "which", "frankenphp"], {
      cwd: packageRoot,
      stdout: "pipe",
      stderr: "pipe",
      windowsHide: true,
    });
    const [frankenphpPath, whichExit] = await Promise.all([
      new Response(which.stdout).text(),
      which.exited,
    ]);
    expect(whichExit).toBe(0);

    const run = Bun.spawn(
      [
        frankenphpPath.trim(),
        "php-cli",
        path.join(packageRoot, "test", "recovery-and-catalog.php"),
      ],
      {
        cwd: packageRoot,
        stdout: "pipe",
        stderr: "pipe",
        windowsHide: true,
      },
    );
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(run.stdout).text(),
      new Response(run.stderr).text(),
      run.exited,
    ]);
    expect(exitCode, stderr || stdout).toBe(0);
    expect(stdout).toContain(
      "Recovery forum handling and deeper theme catalog validation passed",
    );
  });
});
