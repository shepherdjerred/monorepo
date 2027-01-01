import { describe, expect, test } from "vitest";
import { privateLockOwner } from "./playwright-lock-inputs.ts";

const dir = "packages/mail";
const name = "@shepherdjerred/mail";
const root = { name: "root" };
const owner = { dir, name };

function version(major: number) {
  return [
    "nodemailer@" + String(major) + ".0.0",
    "",
    {},
    "sha512-" + "a".repeat(86) + "==",
  ];
}
function fixture(major: number, other: object = {}, extra: object = {}) {
  return {
    lockfileVersion: 2,
    configVersion: 1,
    workspaces: {
      "": root,
      [dir]: {
        name,
        dependencies: { nodemailer: "^" + String(major) + ".0.0" },
      },
      "packages/reader": { name: "reader", ...other },
    },
    packages: { nodemailer: version(major), ...extra },
  };
}

const before = JSON.stringify(fixture(10));
const after = JSON.stringify(fixture(11));
const v3Lock = (major: number, pin: string) =>
  JSON.stringify({
    ...fixture(major),
    lockfileVersion: 3,
    overrides: { "markdown-it@15.0.3": { ".": pin } },
  });
const updated = (overrides: object) =>
  JSON.stringify({ ...fixture(11), ...overrides });

const shadowed = (major: number) =>
  JSON.stringify(
    fixture(
      major,
      { devDependencies: { nodemailer: "9.0.0" } },
      { "reader/nodemailer": version(9) },
    ),
  );

const optionalPeer = (major: number) =>
  JSON.stringify(
    fixture(
      major,
      { dependencies: { transport: "*" } },
      {
        transport: [
          "transport@1.0.0",
          "",
          {
            peerDependencies: { nodemailer: "*" },
            optionalPeers: ["nodemailer"],
          },
          "sha512-unchanged",
        ],
      },
    ),
  );

const withRoot = (major: number) => {
  const input = fixture(major);
  return JSON.stringify({
    ...input,
    workspaces: {
      ...input.workspaces,
      "": { ...root, devDependencies: { nodemailer: "*" } },
    },
  });
};

const broken = (major: number) =>
  JSON.stringify(fixture(major, { dependencies: { missing: "*" } }));

describe("privateLockOwner", () => {
  test("proves the same private package on both sides, including Bun's trailing commas", () => {
    expect(privateLockOwner(before, after.replace(/\}$/u, ",}"))).toEqual(
      owner,
    );
    expect(privateLockOwner(after, before)).toEqual(owner);
    expect(
      privateLockOwner(before, updated({ packages: fixture(10).packages })),
    ).toEqual(owner);
  });

  test("respects nested package keys when versions shadow each other", () => {
    expect(privateLockOwner(shadowed(10), shadowed(11))).toEqual(owner);
  });

  test("requires named workspace links and handles optional peers absent from the install", () => {
    for (const spec of ["workspace:*", "^1.0.0", "workspace:alias"]) {
      const lock = (major: number) =>
        JSON.stringify(
          fixture(major, {
            dependencies: { [name]: spec },
            peerDependencies: { "absent-peer": "*" },
            optionalPeers: ["absent-peer"],
          }),
        );
      expect(privateLockOwner(lock(10), lock(11))).toEqual(
        spec === "workspace:*" ? owner : null,
      );
    }
  });

  test("rejects comments or ambiguous JSON while preserving escapes inside string values", () => {
    for (const comment of ["// trailing comma\n", "/* trailing comma */"]) {
      expect(
        privateLockOwner(before, after.replace(/^\{/u, "{ " + comment)),
      ).toBeNull();
      expect(
        privateLockOwner(before, after.replace(/\}$/u, ", " + comment + " }")),
      ).toBeNull();
    }
    const escaped = {
      bin: { reader: String.raw`bin/a "quoted" path \ with // markers` },
    };
    expect(
      privateLockOwner(
        JSON.stringify(fixture(10, escaped)),
        JSON.stringify(fixture(11, escaped)),
      ),
    ).toEqual(owner);
  });

  test("refuses to infer a private dependency from malformed records", () => {
    const { workspaces } = fixture(11);
    for (const next of [
      updated({ futureSettings: true }),
      updated({ workspaces: { ...workspaces, [dir]: null } }),
      updated({ workspaces: { ...workspaces, [dir]: {} } }),
      updated({
        workspaces: { ...workspaces, [dir]: { name, dependencies: [] } },
      }),
      updated({
        workspaces: {
          ...workspaces,
          [dir]: { name, dependencies: { nodemailer: 11 } },
        },
      }),
      updated({ packages: { nodemailer: {} } }),
      updated({ packages: { nodemailer: [11] } }),
    ]) {
      expect(() => privateLockOwner(before, next)).toThrow(
        /lockfile|workspace/u,
      );
    }
  });

  test.each([
    "dependencies",
    "optionalDependencies",
    "devDependencies",
    "peerDependencies",
  ])("includes %s of every other workspace in the shared set", (field) => {
    const lock = (major: number) =>
      JSON.stringify(fixture(major, { [field]: { nodemailer: "*" } }));
    expect(privateLockOwner(lock(10), lock(11))).toBeNull();
  });

  test("includes installed optional peers and root dependencies", () => {
    expect(privateLockOwner(optionalPeer(10), optionalPeer(11))).toBeNull();
    expect(privateLockOwner(withRoot(10), withRoot(11))).toBeNull();
  });

  test("v3 requires identical version-qualified overrides", () => {
    expect(
      privateLockOwner(v3Lock(10, "15.3.0"), v3Lock(11, "15.3.0")),
    ).toEqual(owner);
    expect(
      privateLockOwner(v3Lock(10, "15.0.3"), v3Lock(11, "15.3.0")),
    ).toBeNull();
  });

  test("rejects unknown owners and structural or shared changes", () => {
    const { workspaces, packages } = fixture(11);
    for (const next of [
      "[]",
      before,
      updated({ configVersion: 2 }),
      updated({ lockfileVersion: 3 }),
      updated({ workspaces: null }),
      updated({ packages: [] }),
      updated({ overrides: { nodemailer: "11.0.0" } }),
      updated({
        workspaces: { ...workspaces, "packages/reader": { name: "renamed" } },
      }),
      updated({ workspaces: { ...workspaces, [dir]: { name: "renamed" } } }),
      updated({ workspaces: { [dir]: workspaces[dir] } }),
      updated({
        workspaces: {
          ...workspaces,
          "": { ...root, dependencies: { [name]: "workspace:*" } },
        },
      }),
      updated({ packages: { ...packages, "reader/nodemailer": version(9) } }),
      updated({ packages: { renamed: version(11) } }),
      updated({ packages: { nodemailer: ["nodemailer@workspace:other"] } }),
      updated({
        packages: { nodemailer: ["nodemailer@11.0.0", "", {}, "sha512-bad"] },
      }),
      after.replace('"packages":', '"packages":{},"packages":'),
    ]) {
      expect(privateLockOwner(before, next), next).toBeNull();
    }
  });

  test("rejects an unowned baseline resolution and an unreadable graph", () => {
    const unowned = JSON.stringify({
      ...fixture(10),
      workspaces: { ...fixture(10).workspaces, [dir]: { name } },
    });
    expect(privateLockOwner(unowned, after)).toBeNull();
    expect(privateLockOwner(after, unowned)).toBeNull();
    expect(() => privateLockOwner(broken(10), broken(11))).toThrow(/missing/u);
  });
});
