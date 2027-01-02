import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

import {
  checkHtmlFiles,
  checkRepository,
  isHtmlLintCandidate,
  runCli,
  validateAstroContent,
  validateHtmlContent,
} from "./check-html-lint.ts";

let scratch: string;

beforeEach(async () => {
  scratch = await mkdtemp(path.join(tmpdir(), "html-lint-"));
});

afterEach(async () => {
  await rm(scratch, { recursive: true, force: true });
});

const VALID_HTML = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <title>Accessible Page</title>
  </head>
  <body>
    <main>
      <h1 id="heading">Hello</h1>
      <img src="photo.png" alt="Sample photo" />
      <button type="button">Submit</button>
      <a href="https://example.com">External link</a>
    </main>
  </body>
</html>
`;

const VALID_ASTRO = `---
const ready = true;
const title = "Demo";
---

<html lang="en">
  <head>
    <title>{title}</title>
  </head>
  <body>
    <main>
      {ready ? <h1 id="hero">Ready</h1> : <h1 id="hero">Loading</h1>}
      <img src="/logo.png" alt="Logo" />
      <button type="button">Go</button>
      <a href="https://example.com">Home</a>
    </main>
  </body>
</html>
`;

describe("isHtmlLintCandidate", () => {
  test("selects .html and .astro files outside excluded trees", () => {
    for (const candidate of [
      "packages/resume/index.html",
      "packages/glitter/public/index.html",
      "packages/sjer.red/src/pages/index.astro",
      "packages/webring/example/src/pages/index.astro",
    ]) {
      expect(isHtmlLintCandidate(candidate)).toBe(true);
    }
  });

  test("excludes sandbox/, verbatim patch-notes-archive/, and non-HTML/Astro files", () => {
    for (const excluded of [
      "sandbox/scratch/broken.html",
      "sandbox/scratch/demo.astro",
      "packages/scout-for-lol/packages/data/patch-notes-archive/26.24.html",
      "packages/app/index.ts",
      "packages/app/README.md",
    ]) {
      expect(isHtmlLintCandidate(excluded)).toBe(false);
    }
  });
});

describe("validateHtmlContent", () => {
  test("accepts valid accessible HTML5 documents", async () => {
    expect(await validateHtmlContent(VALID_HTML, "valid.html")).toBeUndefined();
  });

  test("rejects duplicate IDs", async () => {
    const html = `<!doctype html>
<html lang="en">
  <head><title>Dup</title></head>
  <body><div id="dup"></div><div id="dup"></div></body>
</html>
`;
    const problem = await validateHtmlContent(html, "dup.html");
    expect(problem).toContain("no-dup-id");
  });

  test("rejects <img> missing alt attribute", async () => {
    const html = `<!doctype html>
<html lang="en">
  <head><title>Img</title></head>
  <body><img src="x.png" /></body>
</html>
`;
    const problem = await validateHtmlContent(html, "img.html");
    expect(problem).toContain("wcag/h37");
  });

  test("rejects <html> missing lang attribute", async () => {
    const html = `<!doctype html>
<html>
  <head><title>No Lang</title></head>
  <body><p>Hello</p></body>
</html>
`;
    const problem = await validateHtmlContent(html, "lang.html");
    expect(problem).toContain("lang");
  });

  test("rejects <head> missing <title>", async () => {
    const html = `<!doctype html>
<html lang="en">
  <head></head>
  <body><p>Hello</p></body>
</html>
`;
    const problem = await validateHtmlContent(html, "title.html");
    expect(problem).toContain("title");
  });

  test("rejects javascript: URLs in href/src/action attributes", async () => {
    const html = `<!doctype html>
<html lang="en">
  <head><title>XSS</title></head>
  <body><a href="javascript:alert(1)">Click</a></body>
</html>
`;
    const problem = await validateHtmlContent(html, "xss.html");
    expect(problem).toContain("no-javascript-url");
  });

  test("ignores javascript: text inside HTML comments, scripts, and styles", async () => {
    const html = `<!doctype html>
<html lang="en">
  <head>
    <title>Safe</title>
    <style>/* href="javascript:void(0)" */</style>
    <script>const sample = 'href="javascript:alert(1)"';</script>
  </head>
  <body>
    <!-- <a href="javascript:alert(1)">commented out</a> -->
    <a href="https://example.com">Safe link</a>
  </body>
</html>
`;
    expect(await validateHtmlContent(html, "safe.html")).toBeUndefined();
  });

  test("rejects unclosed tags and buttons missing type", async () => {
    const unclosed = `<!doctype html>
<html lang="en">
  <head><title>Unclosed</title></head>
  <body><div><p>hi</div></body>
</html>
`;
    expect(await validateHtmlContent(unclosed, "unclosed.html")).toContain(
      "no-implicit-close",
    );

    const button = `<!doctype html>
<html lang="en">
  <head><title>Btn</title></head>
  <body><button>Go</button></body>
</html>
`;
    expect(await validateHtmlContent(button, "button.html")).toContain(
      "no-implicit-button-type",
    );
  });
});

describe("validateAstroContent", () => {
  test("accepts valid accessible Astro templates including mutually exclusive ternary IDs", () => {
    expect(validateAstroContent(VALID_ASTRO)).toBeUndefined();
  });

  test("rejects malformed Astro syntax", () => {
    const broken = `---
---
<div><span>unclosed</div>
`;
    expect(validateAstroContent(broken)).toContain("astro-parse");
  });

  test("rejects Astro accessibility and security violations", () => {
    expect(validateAstroContent('<img src="a.png" />')).toContain("wcag/h37");
    expect(validateAstroContent("<html><body></body></html>")).toContain(
      "lang",
    );
    expect(validateAstroContent("<button>Click</button>")).toContain(
      "no-implicit-button-type",
    );
    expect(validateAstroContent('<iframe src="/x"></iframe>')).toContain(
      "element-required-attributes",
    );
    expect(
      validateAstroContent('<a href="javascript:alert(1)">Bad</a>'),
    ).toContain("no-javascript-url");
    expect(
      validateAstroContent('<a href={"javascript:alert(1)"}>Bad</a>'),
    ).toContain("no-javascript-url");
    expect(
      validateAstroContent("<a href={`javascript:alert(1)`}>Bad</a>"),
    ).toContain("no-javascript-url");
    expect(
      validateAstroContent('<div id="same"></div><div id="same"></div>'),
    ).toContain("no-dup-id");
    expect(
      validateAstroContent('<div id={"same"}></div><div id={`same`}></div>'),
    ).toContain("no-dup-id");
    expect(
      validateAstroContent(
        '{ready ? <div id="hero"></div> : <span id="hero"></span>}<section id="hero"></section>',
      ),
    ).toContain("no-dup-id");
    expect(
      validateAstroContent("<a href={`javascript:${code}`}>Bad</a>"),
    ).toContain("no-javascript-url");
  });

  test("accepts Astro spread attributes and dynamic expression attributes", () => {
    const astro = `---
const props = { alt: "Dynamic" };
const dynamicHref = "/docs";
---

<img src="/a.png" {...props} />
<button {...props}>Go</button>
<a href={dynamicHref}>Docs</a>
<div id={\`item-\${1}\`}></div>
<div id={\`item-\${2}\`}></div>
`;
    expect(validateAstroContent(astro)).toBeUndefined();
  });
});

describe("checkHtmlFiles, checkRepository & CLI negative fixtures", () => {
  test("reports seeded violations and guards against vacuity", async () => {
    await Bun.write(path.join(scratch, "valid.html"), VALID_HTML);
    await Bun.write(
      path.join(scratch, "missing-alt.html"),
      '<!doctype html><html lang="en"><head><title>T</title></head><body><img src="x.png" /></body></html>\n',
    );
    await Bun.write(
      path.join(scratch, "bad.astro"),
      '---\n---\n<a href="javascript:alert(1)">x</a>\n',
    );

    const result = await checkHtmlFiles(
      ["valid.html", "missing-alt.html", "bad.astro"],
      scratch,
    );
    expect(result.checked).toBe(3);
    expect(result.failures).toHaveLength(2);
    expect(result.failures[0]).toContain("bad.astro:");
    expect(result.failures[1]).toContain("missing-alt.html:");

    const ok = await checkRepository(["valid.html", "README.md"], scratch);
    expect(ok).toEqual({ checked: 1, failures: [] });

    await expect(checkRepository(["README.md"], scratch)).rejects.toThrow(
      "discovery rules are broken",
    );

    const logs: string[] = [];
    const errors: string[] = [];
    const io = {
      log: (line: string) => logs.push(line),
      error: (line: string) => errors.push(line),
    };
    expect(await runCli(["valid.html"], scratch, io)).toBe(0);
    expect(logs).toEqual(["check-html-lint: OK (1 files)"]);
    expect(await runCli(["valid.html", "bad.astro"], scratch, io)).toBe(1);
    expect(errors.some((line) => line.includes("bad.astro"))).toBe(true);
    expect(errors.some((line) => line.includes("1 of 2 files"))).toBe(true);
  });

  test("CLI exits non-zero on seeded HTML/Astro violations and zero on valid fixtures", async () => {
    const scriptPath = path.join(import.meta.dir, "check-html-lint.ts");
    const validHtmlPath = path.join(scratch, "valid.html");
    const validAstroPath = path.join(scratch, "valid.astro");
    const dupIdPath = path.join(scratch, "dup-id.html");
    const jsHrefPath = path.join(scratch, "js-href.html");
    const badAstroPath = path.join(scratch, "bad.astro");

    await Bun.write(validHtmlPath, VALID_HTML);
    await Bun.write(validAstroPath, VALID_ASTRO);
    await Bun.write(
      dupIdPath,
      '<!doctype html><html lang="en"><head><title>T</title></head><body><p id="a">1</p><p id="a">2</p></body></html>\n',
    );
    await Bun.write(
      jsHrefPath,
      '<!doctype html><html lang="en"><head><title>T</title></head><body><a href="javascript:alert(1)">x</a></body></html>\n',
    );
    await Bun.write(badAstroPath, '---\n---\n<img src="x.png" />\n');

    const okProc = Bun.spawn(
      [process.execPath, scriptPath, validHtmlPath, validAstroPath],
      { stdout: "pipe", stderr: "pipe", windowsHide: true },
    );
    expect(await okProc.exited).toBe(0);

    for (const [fixture, expectedText] of [
      [dupIdPath, "no-dup-id"],
      [jsHrefPath, "no-javascript-url"],
      [badAstroPath, "wcag/h37"],
    ] as const) {
      const proc = Bun.spawn([process.execPath, scriptPath, fixture], {
        stdout: "pipe",
        stderr: "pipe",
        windowsHide: true,
      });
      expect(await proc.exited).toBe(1);
      const stderr = await new Response(proc.stderr).text();
      expect(stderr).toContain("FAIL");
      expect(stderr).toContain(expectedText);
    }
  });
});
