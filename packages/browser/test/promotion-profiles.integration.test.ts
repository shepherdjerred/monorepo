import { cp, mkdir, readdir, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  HEADLESS,
  PROFILE,
  type PromotionHarness,
  requireNode,
  useHarness,
} from "./promotion-harness.ts";
import { ORIGIN } from "./promotion-pages.ts";

function temporaryName(): string {
  return `storm-public-${crypto.randomUUID()}`;
}

const profileDir = (harness: PromotionHarness, name: string) =>
  path.join(harness.dir, "profiles", name);

describe("anonymous profiles for promotion", () => {
  const harness = useHarness();
  const read = (name: string) => harness().call(`/v1/profiles/${name}`);
  const remove = (name: string, token = "promotion") =>
    harness().call(`/v1/profiles/${name}`, { method: "DELETE", token });
  const create = (body: object) => harness().call("/v1/profiles", { body });

  it("uses HTTP/1.1 for anonymous profiles only", async () => {
    const name = temporaryName();
    await create({ name });
    await harness().startProfile(name);
    await harness().startProfile(PROFILE);
    const commandOf = async (profile: string) => {
      const list = Bun.spawn(["ps", "-Awwo", "args"], {
        stdout: "pipe",
        windowsHide: true,
      });
      const commands = await new Response(list.stdout).text();
      const flag = `--user-data-dir=${profileDir(harness(), profile)} `;
      return commands
        .split("\n")
        .find((line) => line.includes(flag) && !line.includes("--type="));
    };
    expect(await commandOf(name)).toContain("--disable-http2");
    const signedIn = await commandOf(PROFILE);
    expect(signedIn).toBeDefined();
    expect(signedIn).not.toContain("--disable-http2");
  }, 30_000);

  it("creates, uses, stops, and deletes an anonymous profile", async () => {
    const name = temporaryName();
    expect(await create({ name })).toMatchObject({
      status: 200,
      body: { name, created: true, running: false },
    });
    expect(await read(name)).toEqual({
      status: 200,
      body: {
        id: name,
        name,
        state: "stopped",
        running: false,
        locked: false,
        headed: false,
        sessionId: null,
        extensionsLoaded: [],
        tabCount: 0,
        lastActiveAt: null,
      },
    });

    const sessionId = await harness().startProfile(name);
    expect(await read(name)).toMatchObject({
      status: 200,
      body: { state: "running", running: true, sessionId },
    });
    expect(await remove(name)).toMatchObject({
      status: 409,
      body: { code: "profile_in_use" },
    });

    await harness().call(`/v1/profiles/${name}/stop`, { body: {} });
    expect(await read(name)).toMatchObject({
      status: 200,
      body: { state: "stopped", running: false, locked: false },
    });
    expect(await remove(name)).toEqual({
      status: 200,
      body: { deleted: true },
    });
    const gone = { status: 404, body: { code: "profile_not_found" } };
    expect(await read(name)).toMatchObject(gone);
    expect(await remove(name)).toMatchObject(gone);
    // Starting it again must not quietly bring it back.
    expect(
      await harness().call(`/v1/profiles/${name}/start`, { body: HEADLESS }),
    ).toMatchObject(gone);
    expect(await readdir(path.join(harness().dir, "profiles"))).not.toContain(
      name,
    );
  }, 30_000);

  it("refuses to delete while a start or a stop is under way", async () => {
    const name = temporaryName();
    await create({ name });
    const starting = harness().startProfile(name);
    const { pool } = harness().manager;
    await vi.waitFor(
      () => {
        expect(pool.profileState(name)).toBe("starting");
      },
      { interval: 1 },
    );
    expect(await remove(name)).toMatchObject({ status: 409 });
    await starting;
    const stopping = harness().call(`/v1/profiles/${name}/stop`, { body: {} });
    await vi.waitFor(
      () => {
        expect(pool.profileState(name)).toBe("stopping");
      },
      { interval: 1 },
    );
    expect(await remove(name)).toMatchObject({ status: 409 });
    await stopping;
    expect(await remove(name)).toMatchObject({ status: 200 });
  }, 30_000);

  it("never deletes a signed-in profile, whoever asks", async () => {
    await create({ name: PROFILE });
    for (const token of ["promotion", "local"]) {
      expect(await remove(PROFILE, token)).toMatchObject({
        status: 400,
        body: { code: "profile_not_temporary" },
      });
    }
    expect(await remove(temporaryName(), "hub")).toMatchObject({ status: 403 });
    expect(await remove("subhd")).toMatchObject({ status: 403 });
    expect(await remove("storm-public-short")).toMatchObject({ status: 403 });
    for (const name of [
      `..%2F${PROFILE}`,
      `${temporaryName()}%2F..%2F${PROFILE}`,
      "..",
      "%2E%2E",
    ]) {
      const reply = await remove(name);
      expect(reply.status).toBeGreaterThanOrEqual(400);
    }
    expect(await read(PROFILE)).toMatchObject({ status: 200 });
  }, 30_000);

  it("does not follow a symlink out of the profiles directory", async () => {
    const outside = path.join(harness().dir, "outside");
    await mkdir(outside);
    await writeFile(path.join(outside, "keep"), "kept");

    const linked = temporaryName();
    await symlink(outside, profileDir(harness(), linked));
    expect(await remove(linked)).toMatchObject({
      status: 409,
      body: { code: "profile_unsafe" },
    });
    // Nor may Chrome be started in the directory the link points at.
    expect(
      await harness().call(`/v1/profiles/${linked}/start`, { body: HEADLESS }),
    ).toMatchObject({ status: 404 });

    const containing = temporaryName();
    await create({ name: containing });
    await symlink(
      outside,
      path.join(profileDir(harness(), containing), "inner"),
    );
    expect(await remove(containing)).toMatchObject({ status: 200 });
    expect(await readdir(outside)).toEqual(["keep"]);
  }, 30_000);

  it("treats a profile another Chrome holds as in use", async () => {
    const name = temporaryName();
    await create({ name });
    const lock = path.join(profileDir(harness(), name), "SingletonLock");
    await symlink(`another-host-${String(process.pid)}`, lock);
    expect(await read(name)).toMatchObject({
      body: { running: false, locked: true },
    });
    expect(await remove(name)).toMatchObject({
      status: 409,
      body: { code: "profile_in_use" },
    });

    const mine = temporaryName();
    await create({ name: mine });
    await symlink(
      `${os.hostname()}-${String(process.pid)}`,
      path.join(profileDir(harness(), mine), "SingletonLock"),
    );
    expect(await remove(mine)).toMatchObject({ status: 409 });
  }, 30_000);

  it("says whether a rejected creation changed anything", async () => {
    const name = temporaryName();
    await create({ name });
    const exists = {
      status: 409,
      body: { code: "profile_exists", details: { outcome: "rejected" } },
    };
    expect(await create({ name })).toMatchObject(exists);
    const account = "storm-promotion-example";
    expect(await create({ name: account, exclusive: true })).toMatchObject({
      status: 200,
    });
    expect(await create({ name: account, exclusive: true })).toMatchObject(
      exists,
    );
    expect(await create({ name: account })).toMatchObject({
      status: 200,
      body: { created: false },
    });
    expect(await create({ name: "subhd" })).toMatchObject({ status: 403 });
  }, 30_000);
});

describe("signed-in profiles for promotion", () => {
  const harness = useHarness();

  it("keeps a login when a stopped profile's directory is copied", async () => {
    const tab = await harness().open("/login");
    await tab.evaluate("(localStorage.setItem('seen', 'yes'), true)");
    await harness().call(`/v1/profiles/${PROFILE}/stop`, { body: {} });
    // A clean stop leaves no Singleton files, which name the old host.
    const files = await readdir(profileDir(harness(), PROFILE));
    expect(files.filter((name) => name.startsWith("Singleton"))).toEqual([]);
    const moved = "storm-promotion-moved";
    await cp(profileDir(harness(), PROFILE), profileDir(harness(), moved), {
      recursive: true,
    });

    const opened = await harness().open("/next", moved);
    expect(
      await opened.evaluate(
        "document.cookie + '|' + localStorage.getItem('seen')",
      ),
    ).toBe("session=kept|yes");
    await harness().call(`/v1/profiles/${moved}/stop`, { body: {} });
  }, 30_000);

  it("reports open pages, and keeps the last page only when headed", async () => {
    const tab = await harness().open("/controls");
    const SessionSchema = z.object({
      id: z.string(),
      headed: z.boolean(),
      openPages: z.number(),
    });
    const { sessionId } = z
      .object({ sessionId: z.string() })
      .parse(await harness().body(`/v1/profiles/${PROFILE}`));
    const session = async () =>
      SessionSchema.parse(await harness().body(`/v1/sessions/${sessionId}`));
    // Chrome opens with a blank page that has no tab ID; it is counted too.
    expect(await session()).toMatchObject({ headed: false, openPages: 2 });
    const managed = harness().manager.pool.profileSession(PROFILE);
    if (managed === undefined) throw new Error("the session is running");
    const blank = managed.context
      .pages()
      .find((page) => page.url() === "about:blank");
    await blank?.close();
    expect(await session()).toMatchObject({ openPages: 1 });

    // The same session marked headed: this Mac or CI may have no display.
    Object.assign(managed, { headed: true });
    const last = tab;
    expect(await last.post("close", { keepLastHeadedPage: true })).toEqual({
      status: 200,
      body: { closed: false, kept: true },
    });
    // The kept page stays usable under the same ID.
    await last.post("navigate", { url: `${ORIGIN}/next` });
    requireNode(await last.nodes(), "heading", "Next");
    const second = await harness().open("/controls");
    expect(await second.post("close", { keepLastHeadedPage: true })).toEqual({
      status: 200,
      body: { closed: true, kept: false },
    });

    Object.assign(managed, { headed: false });
    expect(await last.post("close", { keepLastHeadedPage: true })).toEqual({
      status: 200,
      body: { closed: true, kept: false },
    });
    expect(await session()).toMatchObject({ openPages: 0 });
  }, 30_000);
});
