import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  applicationCandidateFingerprint,
  imageRuntimeFingerprint,
  type ImageCommandExecutor,
} from "./application-image-runtime.ts";

const image = `docker.io/shepherdjerred/example@sha256:${"a".repeat(64)}`;
const gateway = "unexpected status from HEAD request: 502 Bad Gateway";
function failure(stderr: string) {
  return { exitCode: 1, stdout: "", stderr };
}

beforeEach(() => {
  vi.spyOn(Bun, "sleep").mockResolvedValue(undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
});

test("retries only the failed image read after a registry gateway error", async () => {
  const metadata = {
    architecture: "amd64",
    os: "linux",
    rootfs: { type: "layers", diff_ids: [] },
    config: {},
  };
  const inspect = vi
    .fn<ImageCommandExecutor>()
    .mockResolvedValueOnce(failure(gateway))
    .mockResolvedValueOnce(failure("connection reset by peer"))
    .mockResolvedValue({
      exitCode: 0,
      stdout: JSON.stringify(metadata),
      stderr: "",
    });
  await expect(imageRuntimeFingerprint(image, inspect)).resolves.toMatch(
    /^[a-f\d]{64}$/u,
  );
  const command = [
    "docker",
    "buildx",
    "imagetools",
    "inspect",
    image,
    "--format",
    "{{json .Image}}",
  ];
  expect(inspect.mock.calls).toEqual([[command], [command], [command]]);
  expect(Bun.sleep).toHaveBeenCalledTimes(2);
});

test("stops retrying image inspection on a rate limit and keeps the last error", async () => {
  const inspect = vi
    .fn<ImageCommandExecutor>()
    .mockResolvedValueOnce({
      exitCode: 1,
      stdout: "HTTP 503 Service Unavailable",
      stderr: "",
    })
    .mockResolvedValue(failure("429 Too Many Requests"));
  await expect(applicationCandidateFingerprint(image, inspect)).rejects.toThrow(
    "429 Too Many Requests",
  );
  expect(inspect).toHaveBeenCalledTimes(2);
  expect(Bun.sleep).toHaveBeenCalledTimes(1);
});

test.each([
  "failed to authorize: failed to fetch token: 502 Bad Gateway",
  "denied: credentials rejected after connection reset by peer",
  "429 Too Many Requests: gateway timeout",
  "503 Service Unavailable, Retry-After: 60",
  "MANIFEST_UNKNOWN: manifest unknown after i/o timeout",
  "404 Not Found: context deadline exceeded",
])(
  "does not retry image inspection on a specific refusal: %s",
  async (detail) => {
    const inspect = vi
      .fn<ImageCommandExecutor>()
      .mockResolvedValue(failure(detail));
    await expect(
      applicationCandidateFingerprint(image, inspect),
    ).rejects.toThrow(detail);
    expect(inspect).toHaveBeenCalledTimes(1);
    expect(Bun.sleep).not.toHaveBeenCalled();
  },
);

test("does not retry invalid metadata after a successful registry read", async () => {
  const inspect = vi.fn<ImageCommandExecutor>().mockResolvedValue({
    exitCode: 0,
    stdout: "not JSON",
    stderr: "",
  });
  await expect(imageRuntimeFingerprint(image, inspect)).rejects.toThrow(
    SyntaxError,
  );
  expect(inspect).toHaveBeenCalledTimes(1);
  expect(Bun.sleep).not.toHaveBeenCalled();
});
