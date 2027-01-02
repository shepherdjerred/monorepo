import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { themeCatalog } from "@shepherdjerred/storm-theme";

// Drive the real native chooser in a disposable local preview, never a deployed forum.
// Pass a tab from `toolkit browser open http://127.0.0.1:18796/ --json`.
const tab = z
  .string()
  .regex(/^tab_[\w-]+$/)
  .parse(Bun.argv[2]);
const output = z.string().min(1).parse(Bun.argv[3]);
const modes =
  Bun.argv[4] === undefined
    ? (["light", "dark"] as const)
    : [z.enum(["light", "dark"]).parse(Bun.argv[4])];
const origin = "http://127.0.0.1:18796";
async function browser(command: string, ...args: readonly string[]) {
  const child = Bun.spawn(
    ["toolkit", "browser", command, "--tab", tab, ...args, "--json"],
    { stdout: "pipe", stderr: "pipe", timeout: 30_000, windowsHide: true },
  );
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  assert.equal(exitCode, 0, `toolkit browser ${command} failed: ${stderr}`);
  const parsed: unknown = JSON.parse(stdout);
  return parsed;
}
async function evaluate(expression: string) {
  return z
    .object({ result: z.unknown() })
    .parse(await browser("eval", expression)).result;
}
async function navigate(url: string) {
  await browser("nav", url);
}
async function submit(selector: string) {
  await evaluate("window.stormSubmitPending = true");
  await browser("click", `css:${selector}`);
  // The click returns before the form post finishes; a new document clears the mark.
  const deadline = Date.now() + 30_000;
  while (
    (await evaluate(
      "window.stormSubmitPending !== true && document.readyState === 'complete'",
    )) !== true
  ) {
    assert.ok(Date.now() < deadline, "The chooser form was never submitted");
    await Bun.sleep(100);
  }
}
async function viewport(width: number, height: number) {
  await browser(
    "emulation",
    "--viewport",
    `${String(width)}x${String(height)}`,
  );
}
const RenderSchema = z.object({
  origin: z.literal(origin),
  nav: z.string(),
  scenery: z.string(),
  decoration: z.string(),
  overflow: z.number(),
  headerVisible: z.boolean(),
  footer: z.string(),
  errors: z.boolean(),
});
async function renderState() {
  return RenderSchema.parse(
    await evaluate(`({
    origin:location.origin,
    nav:getComputedStyle(document.querySelector('.p-nav')).backgroundColor,
    scenery:getComputedStyle(document.body).backgroundImage,
    decoration:getComputedStyle(document.querySelector('.stormGarland')).backgroundImage,
    overflow:document.documentElement.scrollWidth - innerWidth,
    headerVisible:document.querySelector('.flexile-headerContent').getBoundingClientRect().height > 0,
    footer:getComputedStyle(document.querySelector('.p-footer')).backgroundColor,
    errors:document.title.startsWith('Oops!') || document.body.innerText.includes('An unexpected error occurred')
  })`),
  );
}
const rgb = (hex: string) =>
  `rgb(${[1, 3, 5].map((start) => Number.parseInt(hex.slice(start, start + 2), 16)).join(", ")})`;
await mkdir(output, { recursive: true });
await navigate(`${origin}/`);
const initialState = await renderState();
assert.equal(initialState.origin, origin);
const assets = new Set([
  ...Object.values(themeCatalog.scenery).flatMap((scene) => [
    scene.desktop,
    scene.mobile,
  ]),
  ...themeCatalog.themes.flatMap((theme) =>
    theme.decoration === null ? [] : [theme.decoration],
  ),
  ...themeCatalog.themes.flatMap((theme) => Object.values(theme.logos)),
  "logo.svg",
]);
for (const asset of assets) {
  const response = await fetch(`${origin}/styles/storm/${asset}`, {
    signal: AbortSignal.timeout(10_000),
  });
  assert.equal(response.status, 200, `Asset failed: ${asset}`);
  await response.arrayBuffer();
}
for (const mode of modes) {
  for (const theme of themeCatalog.themes) {
    await viewport(1440, 960);
    await navigate(`${origin}/misc/style`);
    await browser("check", `css:input[name="storm_mode"][value="${mode}"]`);
    await browser("select", 'css:select[name="storm_theme"]', theme.id);
    await submit('form[action*="misc/style"] button[type="submit"]');
    await navigate(`${origin}/misc/style`);
    const selection = await evaluate(
      `({mode:document.querySelector('input[name="storm_mode"]:checked').value,
        theme:document.querySelector('select[name="storm_theme"]').value})`,
    );
    assert.deepEqual(selection, { mode, theme: theme.id });
    await navigate(`${origin}/`);
    for (const [size, width, height] of [
      ["desktop", 1440, 960],
      ["mobile", 390, 844],
    ] as const) {
      await viewport(width, height);
      const state = await renderState();
      assert.equal(
        state.errors,
        false,
        `${mode}:${theme.id} rendered an error`,
      );
      assert.equal(
        state.nav,
        rgb(theme.palettes[mode].chromeBg),
        `${mode}:${theme.id} selection was not persisted`,
      );
      assert.ok(
        state.overflow <= 1,
        `${mode}:${theme.id} overflows on ${size}`,
      );
      assert.equal(
        state.headerVisible,
        true,
        `${mode}:${theme.id} header hidden on ${size}`,
      );
      assert.equal(state.footer, "rgb(27, 27, 27)");
      const scene = themeCatalog.scenery[theme.scenery];
      assert.ok(scene !== undefined);
      assert.ok(
        state.scenery.includes(
          size === "desktop" ? scene.desktop : scene.mobile,
        ),
      );
      if (theme.decoration !== null)
        assert.ok(state.decoration.includes(theme.decoration));
      await browser(
        "screenshot",
        "-o",
        path.resolve(output, `${mode}-${theme.id}-${size}.png`),
      );
    }
    process.stdout.write(
      `Rendered and verified ${mode}:${theme.id} on desktop and mobile\n`,
    );
  }
}
process.stdout.write(
  `${String(modes.length * themeCatalog.themes.length)} static combinations passed native selection, chooser persistence, asset, layout and header/footer checks.\n`,
);
