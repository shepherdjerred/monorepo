import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

import {
  checkRepository,
  checkXmlFiles,
  isXmlWellformedCandidate,
  validateXmlContent,
} from "./check-xml-wellformed.ts";

let scratch: string;

beforeEach(async () => {
  scratch = await mkdtemp(path.join(tmpdir(), "xml-wellformed-"));
});

afterEach(async () => {
  await rm(scratch, { recursive: true, force: true });
});

describe("isXmlWellformedCandidate", () => {
  test("selects XML, plist, MSBuild, XAML, and SVG files outside sandbox/", () => {
    for (const candidate of [
      "Directory.Build.props",
      "packages/app/Info.plist",
      "packages/app/App.entitlements",
      "packages/app/profile.mobileconfig",
      "packages/app/PrivacyInfo.xcprivacy",
      "packages/site/public/rss-styles.xsl",
      "packages/win/App.csproj",
      "packages/win/Directory.Build.targets",
      "packages/win/Solution.slnx",
      "packages/win/MainWindow.xaml",
      "packages/win/Package.nuspec",
      "packages/win/Strings.resx",
      "packages/site/logo.svg",
      "packages/forum/data.xml",
    ]) {
      expect(isXmlWellformedCandidate(candidate)).toBe(true);
    }
  });

  test("excludes sandbox/, chezmoi .tmpl files, and non-XML extensions", () => {
    for (const excluded of [
      "sandbox/scratch/broken.xml",
      "packages/dotfiles/Info.plist.tmpl",
      "packages/app/index.html",
      "packages/app/data.json",
      "packages/app/Makefile",
    ]) {
      expect(isXmlWellformedCandidate(excluded)).toBe(false);
    }
  });
});

describe("validateXmlContent", () => {
  test("accepts well-formed XML, plist with DOCTYPE, XAML, SVG, and UTF-8 BOM", () => {
    const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>Label</key><string>com.example.app</string></dict></plist>`;
    expect(validateXmlContent(plist)).toBeUndefined();
    expect(
      validateXmlContent('\u{FEFF}<Project Sdk="Microsoft.NET.Sdk"></Project>'),
    ).toBeUndefined();
    expect(
      validateXmlContent(
        '<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0"/></svg>',
      ),
    ).toBeUndefined();
  });

  test("rejects malformed XML negative fixtures", () => {
    expect(validateXmlContent("<root><unclosed></root>")).toBeDefined();
    expect(validateXmlContent("<root><a></b></root>")).toBeDefined();
    expect(validateXmlContent('<root a="1" a="2"/>')).toBeDefined();
    expect(validateXmlContent("<root a=1/>")).toBeDefined();
    expect(validateXmlContent("")).toBeDefined();
    expect(validateXmlContent("not xml at all")).toBeDefined();
  });
});

describe("checkXmlFiles & checkRepository", () => {
  test("reports malformed negative fixture files and passes valid ones", async () => {
    const validPath = path.join(scratch, "valid.xml");
    const brokenPath = path.join(scratch, "broken.xml");
    await Bun.write(validPath, "<root><ok/></root>\n");
    await Bun.write(brokenPath, "<root><unclosed></root>\n");

    const result = await checkXmlFiles(["valid.xml", "broken.xml"], scratch);
    expect(result.checked).toBe(2);
    expect(result.failures).toHaveLength(1);
    expect(result.failures[0]).toContain("broken.xml:");
  });

  test("checkRepository checks filtered tracked files and guards against vacuity", async () => {
    await Bun.write(path.join(scratch, "ok.plist"), "<plist><dict/></plist>\n");
    const ok = await checkRepository(["ok.plist", "README.md"], scratch);
    expect(ok).toEqual({ checked: 1, failures: [] });

    await expect(checkRepository(["README.md"], scratch)).rejects.toThrow(
      "discovery rules are broken",
    );
  });
});
