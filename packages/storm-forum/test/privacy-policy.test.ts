import { describe, expect, it } from "vitest";
import { z } from "zod";

const AddonSchema = z.object({ version_id: z.number() });

const addonFile = (path: string): Promise<string> =>
  Bun.file(new URL(`../addon/Storm/Forum/${path}`, import.meta.url)).text();

describe("privacy policy template", () => {
  it("states the Discord archive in the template included by the modification", async () => {
    const [templates, modifications, addon] = await Promise.all([
      addonFile("_data/templates.xml"),
      addonFile("_data/template_modifications.xml"),
      addonFile("addon.json"),
    ]);
    expect(modifications).toContain(
      '<xf:include template="storm_tracking_privacy" />',
    );
    expect(modifications).toContain('template="_help_page_privacy_policy"');

    const template =
      /<template type="public" title="storm_tracking_privacy" version_id="(\d+)"[^>]*><!\[CDATA\[([\s\S]*?)\]\]><\/template>/u.exec(
        templates,
      );
    expect(template).not.toBeNull();
    const [, versionId, body] = template ?? [];
    expect(body).toContain(
      "The Storm's Discord server messages and member list are archived daily for backups, moderation history and community statistics.",
    );
    // XenForo only re-imports templates when the add-on version advances.
    expect(Number(versionId)).toBeLessThanOrEqual(
      AddonSchema.parse(JSON.parse(addon)).version_id,
    );
  });
});
