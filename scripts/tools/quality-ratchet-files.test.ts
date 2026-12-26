import { describe, expect, test } from "vitest";

import {
  extensionOf,
  fileTypeOf,
  fileTypeOfName,
  fileTypeOfShebang,
  isInScope,
  isLengthChecked,
  isTestPath,
  languageOfPath,
  languageOfShebang,
  needsShebang,
  physicalLines,
} from "./quality-ratchet-files.ts";

describe("isInScope", () => {
  test("keeps hand-written code under the search roots and the repository root", () => {
    expect(isInScope("packages/a/src/index.ts")).toBe(true);
    expect(isInScope("ci/scripts/toolchain.sh")).toBe(true);
    expect(isInScope("package.json")).toBe(true);
  });

  test("drops generated code, the vendored fork and unlisted roots", () => {
    expect(isInScope("packages/a/generated/client.ts")).toBe(false);
    expect(isInScope("packages/discord-video-stream/src/a.ts")).toBe(false);
    expect(isInScope("scripts/tools/quality-ratchet-rules.ts")).toBe(false);
    expect(isInScope("sandbox/practice/a.ts")).toBe(false);
  });
});

describe("extensionOf", () => {
  test("lower-cases the extension and ignores dotfiles and bare names", () => {
    expect(extensionOf("a/b/Main.TS")).toBe("ts");
    expect(extensionOf("a/.gitignore")).toBeUndefined();
    expect(extensionOf("a/Makefile")).toBeUndefined();
  });
});

describe("fileTypeOfName", () => {
  test("reads the type from the extension", () => {
    expect(fileTypeOfName("a/main.rs")).toBe("rust");
    expect(fileTypeOfName("a/run.sh")).toBe("shell");
    expect(fileTypeOfName("a/page.astro")).toBe("astro");
    expect(fileTypeOfName("a/notes.txt")).toBeUndefined();
  });

  test("recognises Dockerfiles and chezmoi shell startup files", () => {
    expect(fileTypeOfName("a/Dockerfile")).toBe("dockerfile");
    expect(fileTypeOfName("a/Dockerfile.dev")).toBe("dockerfile");
    expect(fileTypeOfName("a/Dockerfile.dockerignore")).toBeUndefined();
    expect(fileTypeOfName("a/app.dockerfile")).toBe("dockerfile");
    expect(fileTypeOfName("a/dot_zshrc")).toBe("shell");
    expect(fileTypeOfName("a/private_dot_bashrc")).toBe("shell");
  });

  test("leaves an extensionless file to its shebang", () => {
    expect(fileTypeOfName("bin/tool")).toBe("unknown");
    expect(needsShebang("bin/tool")).toBe(true);
    expect(needsShebang("bin/tool.sh")).toBe(false);
  });
});

describe("fileTypeOfShebang", () => {
  test("maps interpreters to types", () => {
    expect(fileTypeOfShebang("#!/usr/bin/env python3.12")).toBe("python");
    expect(fileTypeOfShebang("#!/usr/bin/env fish")).toBe("fish");
    expect(fileTypeOfShebang("#!/bin/bash")).toBe("shell");
    expect(fileTypeOfShebang("#!/bin/zsh")).toBe("shell");
    expect(fileTypeOfShebang("#!/usr/bin/env bun")).toBe("typescript");
    expect(fileTypeOfShebang("#!/usr/bin/env node")).toBe("typescript");
  });

  test("returns undefined for a non-shebang or an unknown interpreter", () => {
    expect(fileTypeOfShebang("echo hi")).toBeUndefined();
    expect(fileTypeOfShebang("#!/usr/bin/env ruby")).toBeUndefined();
  });
});

describe("fileTypeOf", () => {
  test("prefers the name and falls back to the shebang", () => {
    expect(fileTypeOf("a/main.go", "#!/bin/sh")).toBe("go");
    expect(fileTypeOf("bin/tool", "#!/bin/sh")).toBe("shell");
    expect(fileTypeOf("bin/tool", undefined)).toBeUndefined();
  });
});

describe("languageOfPath and languageOfShebang", () => {
  test("map file types to ratchet languages", () => {
    expect(languageOfPath("a/main.rs")).toBe("rust");
    expect(languageOfPath("a/main.tf")).toBe("hcl");
    expect(languageOfPath("a/page.vue")).toBe("typescript");
    expect(languageOfPath("a/types.plist")).toBeUndefined();
    expect(languageOfPath("bin/tool")).toBe("unknown");
    expect(languageOfPath("a/dot_bashrc.tmpl")).toBe("shell");
    expect(languageOfShebang("#!/usr/bin/env python3")).toBe("python");
    expect(languageOfShebang("#!/usr/bin/env fish")).toBeUndefined();
    expect(languageOfShebang("nothing")).toBeUndefined();
  });
});

describe("isTestPath", () => {
  test("follows each language's test convention", () => {
    expect(isTestPath("a/b.test.ts")).toBe(true);
    expect(isTestPath("a/b.spec.tsx")).toBe(true);
    expect(isTestPath("a/tests/x.rs")).toBe(true);
    expect(isTestPath("a/main_test.go")).toBe(true);
    expect(isTestPath("a/test_main.py")).toBe(true);
    expect(isTestPath("a/MainTests.swift")).toBe(true);
    expect(isTestPath("a/main.ts")).toBe(false);
  });

  test("reads Rust unit-test and test-support files outside tests/", () => {
    expect(isTestPath("tests.rs")).toBe(true);
    expect(isTestPath("a/src/db/tests.rs")).toBe(true);
    expect(isTestPath("a/src/limit_tests.rs")).toBe(true);
    expect(isTestPath("a/src/quota_test.rs")).toBe(true);
    expect(isTestPath("a/src/connect/test_support.rs")).toBe(true);
    expect(isTestPath("a/src/latest.rs")).toBe(false);
    expect(isTestPath("a/src/contests.rs")).toBe(false);
    expect(isTestPath("a/src/testing.rs")).toBe(false);
    expect(isTestPath("a/src/test_store.rs")).toBe(false);
    expect(isTestPath("a/src/latest_support.rs")).toBe(false);
    expect(isTestPath("a/src/tests.rs.orig")).toBe(false);
  });
});

describe("isLengthChecked", () => {
  test("reads hand-written source but not data, generated or TypeScript", () => {
    expect(isLengthChecked("packages/a/main.go")).toBe(true);
    expect(isLengthChecked("packages/a/run.sh")).toBe(true);
    expect(isLengthChecked("packages/a/data.json")).toBe(false);
    expect(isLengthChecked("packages/a/main.ts")).toBe(false);
    expect(isLengthChecked("packages/a/generated/main.go")).toBe(false);
    expect(isLengthChecked("packages/a/api.generated.go")).toBe(false);
    expect(isLengthChecked("sandbox/a/main.go")).toBe(false);
    expect(isLengthChecked("packages/a/bin/tool")).toBe(false);
  });
});

const encode = (text: string) => new TextEncoder().encode(text);

describe("physicalLines", () => {
  test("counts newlines plus an unterminated last line", () => {
    expect(physicalLines(encode(""))).toBe(0);
    expect(physicalLines(encode("a\n"))).toBe(1);
    expect(physicalLines(encode("a\nb"))).toBe(2);
    expect(physicalLines(encode("a\n\nb\n"))).toBe(3);
  });
});
