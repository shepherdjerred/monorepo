import { vi } from "vitest";

export function captureLogs(): string[] {
  const out: string[] = [];
  vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
    out.push(args.map(String).join(" "));
  });
  return out;
}

export function captureConsoleStreams(): {
  readonly out: string[];
  readonly err: string[];
} {
  const out = captureLogs();
  const err: string[] = [];
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    err.push(args.map(String).join(" "));
  });
  return { out, err };
}
