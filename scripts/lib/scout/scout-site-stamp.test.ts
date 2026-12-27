import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, test } from "vitest";
import {
  assertScoutArchiveSource,
  hashSiteArchive,
  stampSiteRelease,
} from "./scout-archive.ts";

const SITE_RELEASE_META = "scout-site-release";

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

async function identityOf(extra: Record<string, string>): Promise<string> {
  return stampSiteRelease(await site({ ...SITE, ...extra }));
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
  const base = await identityOf({});
  for (const change of [
    { "app/assets/app.js": `${SITE["app/assets/app.js"]};` },
    { "assets/new.js": "" },
    { ".well-known/security.txt": "contact" },
  ])
    expect(await identityOf(change)).not.toBe(base);
  // Moving a byte between a file's name and its content is a different site.
  expect(await identityOf({ a: "bc" })).not.toBe(await identityOf({ ab: "c" }));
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

test("a page is never stamped twice, and a header element is not a head", async () => {
  const header = "<header></header>";
  const root = await site({ ...SITE, "header.html": header });
  await stampSiteRelease(root);
  expect(await Bun.file(path.join(root, "header.html")).text()).toBe(header);
  await expect(stampSiteRelease(root)).rejects.toThrow("already");
});

test("a build whose app never reads the tag is refused", async () => {
  await expect(
    stampSiteRelease(await site({ ...SITE, "app/assets/app.js": "1" })),
  ).rejects.toThrow("never reads scout-site-release");
});

test("hashSiteArchive hashes files deterministically and detects content changes", async () => {
  const first = await site(SITE);
  const second = await site(Object.fromEntries(Object.entries(SITE).reverse()));
  const changed = await site({ ...SITE, "index.html": "<title>Other</title>" });

  const digest = await hashSiteArchive(first);
  expect(digest).toMatch(/^sha256:[0-9a-f]{64}$/u);
  expect(await hashSiteArchive(second)).toBe(digest);
  expect(await hashSiteArchive(changed)).not.toBe(digest);
});

test("assertScoutArchiveSource requires all release entrypoints", async () => {
  const complete = await site({
    ...SITE,
    "docs/index.html": "<html></html>",
    "404.html": "<html></html>",
  });
  await expect(
    assertScoutArchiveSource(complete, "prod"),
  ).resolves.toBeUndefined();

  const incomplete = await site(SITE);
  await expect(assertScoutArchiveSource(incomplete, "beta")).rejects.toThrow(
    "Scout beta archive is missing docs/index.html",
  );
});
