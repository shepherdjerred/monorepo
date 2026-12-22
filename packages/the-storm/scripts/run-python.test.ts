import { describe, expect, test } from "vitest";
import { isWindowsStoreStub, selectPythonCommand } from "./run-python.ts";

describe("selectPythonCommand", () => {
  test("rejects the Microsoft Store WindowsApps stub and picks a working Python 3 on Windows", () => {
    const probed: string[] = [];
    const selected = selectPythonCommand({
      platform: "win32",
      which: (command) => {
        if (command === "python") {
          return String.raw`C:\Users\Test\AppData\Local\Microsoft\WindowsApps\python.exe`;
        }
        if (command === "py") {
          return String.raw`C:\Windows\py.exe`;
        }
        return null;
      },
      probe: (command) => {
        probed.push(command.join(" "));
        return command[0] === "py";
      },
    });

    expect(selected).toEqual(["py", "-3"]);
    expect(probed).toEqual(["py -3"]);
  });

  test("prefers python on Windows when it is not the WindowsApps stub", () => {
    const selected = selectPythonCommand({
      platform: "win32",
      which: (command) =>
        command === "python"
          ? String.raw`C:\Users\Test\AppData\Local\Programs\Python\Python313\python.exe`
          : null,
      probe: () => true,
    });

    expect(selected).toEqual(["python"]);
  });

  test("prefers python3 on POSIX", () => {
    const selected = selectPythonCommand({
      platform: "linux",
      which: (command) => `/usr/bin/${command}`,
      probe: () => true,
    });

    expect(selected).toEqual(["python3"]);
  });

  test("identifies WindowsApps stub paths", () => {
    expect(
      isWindowsStoreStub(
        String.raw`C:\Users\Jerred\AppData\Local\Microsoft\WindowsApps\python3.exe`,
      ),
    ).toBe(true);
    expect(
      isWindowsStoreStub(
        String.raw`C:\Users\Jerred\AppData\Local\mise\shims\python.exe`,
      ),
    ).toBe(false);
  });

  test("throws when no candidate works", () => {
    expect(() =>
      selectPythonCommand({
        platform: "win32",
        which: () => null,
        probe: () => false,
      }),
    ).toThrow(/Could not find a working Python 3 executable/u);
  });
});
