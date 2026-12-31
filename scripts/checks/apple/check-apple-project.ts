import { SyntaxValidator } from "fast-xml-validator";
import { parse } from "yaml";
import { z } from "zod";

// XcodeGen writes one value per line, with tabs for nested dicts and arrays.
function checkPlist(file: string, source: string) {
  SyntaxValidator.validate(source);
  if (!source.includes('<plist version="1.0">\n<dict>')) {
    throw new Error(
      `${file}: expected an XML property list with a dictionary root`,
    );
  }
  let depth = 0;
  for (const [index, line] of source.trimEnd().split("\n").entries()) {
    const value = line.trim();
    if (/^<\/(?:array|dict)>$/u.test(value)) depth--;
    if (
      value === "" ||
      line !== "\t".repeat(depth) + value ||
      value.includes("><")
    ) {
      throw new Error(
        `${file}:${String(index + 1)}: expected tab-indented property list values, one per line`,
      );
    }
    if (/^<(?:array|dict)>$/u.test(value)) depth++;
  }
}

function checkBuildSettings(file: string, source: string) {
  for (const line of source.trimEnd().split("\n")) {
    if (
      !/^(?:#include\?? "[^"]+"|\w+ = \S.*)$/u.test(line) ||
      line !== line.trimEnd()
    ) {
      throw new Error(`${file}: expected KEY = value or a quoted include`);
    }
  }
}

const project = z.object({
  name: z.string().min(1),
  targets: z.record(
    z.string(),
    z.object({ type: z.string(), platform: z.string() }),
  ),
  schemes: z.record(
    z.string(),
    z.object({ build: z.object(), test: z.object() }),
  ),
});

const files = new Bun.Glob(
  "**/*.{plist,entitlements,xcprivacy,xcconfig,xml,yml,yaml}",
);
for await (const file of files.scan({ dot: true })) {
  if (
    file.startsWith(".build/") ||
    file.startsWith("DerivedData/") ||
    file.startsWith("Iris.xcodeproj/")
  )
    continue;
  const source = await Bun.file(file).text();
  if (!source.endsWith("\n")) throw new Error(`${file}: missing final newline`);
  if (file.endsWith(".xcconfig")) checkBuildSettings(file, source);
  else if (/\.ya?ml$/u.test(file)) {
    const config: unknown = parse(source);
    if (file === "project.yml") project.parse(config);
    else z.record(z.string(), z.unknown()).parse(config);
  } else checkPlist(file, source);
}
