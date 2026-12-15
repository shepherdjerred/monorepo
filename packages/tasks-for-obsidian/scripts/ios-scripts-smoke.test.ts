import { expect, test } from "vitest";

test("iOS script entrypoints load without executing", async () => {
  const modules = await Promise.all([
    import("./ios-logs.ts"),
    import("./check-ios-native-deps.ts"),
  ]);
  expect(modules).toHaveLength(2);
});
