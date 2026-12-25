import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, test } from "vitest";
import {
  SITE_RELEASE_META,
  siteContentIdentity,
  stampPage,
  stampSiteRelease,
} from "./scout-site-stamp.ts";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true });
});

const SITE = {
  "index.html": "<!doctype html><html><head><title>Scout</title></head></html>",
  "app/index.html": '<html><head lang="en"></head></html>',
  "app/assets/app.js": `read("${SITE_RELEASE_META}")`,
};

async function site(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "scout-stamp-"));
  roots.push(root);
  for (const [name, content] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(root, name)), { recursive: true });
    await Bun.write(path.join(root, name), content);
  }
  return root;
}

test("the same site gets the same identity and bytes, whatever the write order", async () => {
  const first = await site(SITE);
  const second = await site(Object.fromEntries(Object.entries(SITE).reverse()));
  const identity = await stampSiteRelease(first);
  expect(identity).toMatch(/^scout-site@sha256:[0-9a-f]{64}$/u);
  expect(await stampSiteRelease(second)).toBe(identity);
  for (const file of Object.keys(SITE))
    expect(await Bun.file(path.join(first, file)).text()).toBe(
      await Bun.file(path.join(second, file)).text(),
    );
});

test("any content, name or dotfile change gives a new identity", async () => {
  const base = await siteContentIdentity(await site(SITE));
  for (const change of [
    { ...SITE, "app/assets/app.js": "2" },
    { ...SITE, "assets/new.js": "" },
    { ...SITE, ".well-known/security.txt": "contact" },
  ])
    expect(await siteContentIdentity(await site(change))).not.toBe(base);
  // Moving a byte across a file boundary is a different site.
  expect(await siteContentIdentity(await site({ a: "bc", d: "" }))).not.toBe(
    await siteContentIdentity(await site({ a: "b", d: "c" })),
  );
});

test("pages carry the identity and scripts are left alone", async () => {
  const root = await site(SITE);
  const identity = await stampSiteRelease(root);
  const tag = `<meta name="${SITE_RELEASE_META}" content="${identity}">`;
  expect(await Bun.file(path.join(root, "index.html")).text()).toBe(
    `<!doctype html><html><head>${tag}<title>Scout</title></head></html>`,
  );
  expect(await Bun.file(path.join(root, "app/index.html")).text()).toContain(
    `<head lang="en">${tag}`,
  );
  expect(await Bun.file(path.join(root, "app/assets/app.js")).text()).toBe(
    SITE["app/assets/app.js"],
  );
});

test("a page without a head is left alone unless it runs scripts", async () => {
  const redirect = '<meta http-equiv="refresh" content="0;url=/docs/">';
  const root = await site({ ...SITE, "commands/index.html": redirect });
  await stampSiteRelease(root);
  expect(await Bun.file(path.join(root, "commands/index.html")).text()).toBe(
    redirect,
  );
  await expect(
    stampSiteRelease(await site({ ...SITE, "x.html": "<script>1</script>" })),
  ).rejects.toThrow("x.html runs scripts but has no head");
});

test("a page is never stamped twice, and a header element is not a head", () => {
  const once = stampPage("<head></head>", "scout-site@sha256:a");
  expect(() => stampPage(once ?? "", "scout-site@sha256:b")).toThrow("already");
  expect(stampPage("<header></header>", "scout-site@sha256:a")).toBeUndefined();
});

test("a build whose app never reads the tag is refused", async () => {
  await expect(
    stampSiteRelease(await site({ ...SITE, "app/assets/app.js": "1" })),
  ).rejects.toThrow("never reads scout-site-release");
});
