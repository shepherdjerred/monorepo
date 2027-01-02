import { expect, test } from "vitest";
import { chmod, mkdtemp, rm } from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import path from "node:path";
import { zstdCompressSync } from "node:zlib";
import { immutableArchiveKey } from "./immutable-archive.ts";

const endpointError =
  'fatal error: Could not connect to the endpoint URL: "https://seaweedfs-s3.tailnet-1a49.ts.net/delivery-artifacts/example"';

const isUpload = (call: string) => call.includes(" --if-none-match ");

const uploadServerError =
  "aws: [ERROR]: An error occurred (InternalError) when calling the PutObject operation (reached max retries: 2): We encountered an internal error, please try again.";

test.each([
  {
    name: "a lost site upload response with matching decompressed bytes",
    compressed: true,
    uploadExit: 75,
    remoteBytes: "reviewed bytes",
    readbackFailures: 0,
    readbackError: "",
    expectedDelays: [],
  },
  {
    name: "a conflicting site archive with valid compression but wrong contents",
    compressed: true,
    uploadExit: 254,
    remoteBytes: "different bytes",
    readbackFailures: 0,
    readbackError: "",
    expectedDelays: [],
    ageDays: 8,
    failure: "not the selected artifact",
  },
  {
    name: "a store restart that failed the upload and its readback",
    uploadExit: 0,
    uploadFailures: 2,
    remoteBytes: "reviewed bytes",
    readbackFailures: 2,
    readbackError:
      "fatal error: An error occurred (500) when calling the HeadObject operation (reached max retries: 2): Internal Server Error",
    expectedDelays: [1000, 2000],
  },
  {
    name: "a store that returned without the archive it failed to accept",
    uploadExit: 0,
    uploadFailures: 1,
    remoteBytes: "reviewed bytes",
    readbackFailures: 1,
    readbackError:
      "fatal error: An error occurred (404) when calling the HeadObject operation: Key does not exist",
    expectedDelays: [1000],
  },
  {
    name: "lost upload response with matching bytes",
    uploadExit: 75,
    remoteBytes: "reviewed bytes",
    readbackFailures: 0,
    readbackError: "",
    expectedDelays: [],
  },
  {
    name: "lost upload response with mismatched bytes",
    uploadExit: 75,
    remoteBytes: "different bytes",
    readbackFailures: 0,
    readbackError: "",
    expectedDelays: [],
    failure: "Published archive failed immutable byte readback",
  },
  {
    name: "create-only conflict followed by a transient endpoint outage",
    uploadExit: 254,
    remoteBytes: "reviewed bytes",
    readbackFailures: 2,
    readbackError: endpointError,
    expectedDelays: [1000, 2000],
  },
  {
    name: "create-only conflict followed by an S3 internal error",
    uploadExit: 254,
    remoteBytes: "reviewed bytes",
    readbackFailures: 1,
    readbackError:
      "download failed: s3://delivery-artifacts/example to /tmp/readback.tar AWS_ERROR_S3_INTERNAL_ERROR: ",
    expectedDelays: [1000],
  },
  {
    name: "create-only conflict followed by a DNS resolution failure",
    uploadExit: 254,
    remoteBytes: "reviewed bytes",
    readbackFailures: 1,
    readbackError:
      "download failed: s3://delivery-artifacts/example to /tmp/readback.tar AWS_IO_DNS_INVALID_NAME: Host name was invalid for dns resolution.",
    expectedDelays: [1000],
  },
  {
    name: "recovered endpoint with mismatched bytes",
    uploadExit: 254,
    remoteBytes: "different bytes",
    readbackFailures: 1,
    readbackError: endpointError,
    expectedDelays: [1000],
    failure: "Published archive failed immutable byte readback",
  },
  {
    name: "persistent endpoint outage",
    uploadExit: 254,
    remoteBytes: "reviewed bytes",
    readbackFailures: 7,
    readbackError: endpointError,
    expectedDelays: [1000, 2000, 4000, 8000, 16_000, 32_000],
    failure: "publication is unconfirmed (upload exit 254, readback exit 1)",
  },
  {
    name: "permanent authorization failure",
    uploadExit: 254,
    remoteBytes: "reviewed bytes",
    readbackFailures: 1,
    readbackError:
      "fatal error: An error occurred (403) when calling HeadObject",
    expectedDelays: [],
    failure: "publication is unconfirmed (upload exit 254, readback exit 1)",
  },
  {
    name: "a create-only conflict with an old plain upload",
    uploadExit: 254,
    remoteBytes: "reviewed bytes",
    readbackFailures: 0,
    readbackError: "",
    expectedDelays: [],
    ageDays: 8,
    refreshes: ["cp"],
  },
  {
    name: "a create-only conflict with an old archive refreshed once before",
    uploadExit: 254,
    remoteBytes: "reviewed bytes",
    readbackFailures: 0,
    readbackError: "",
    expectedDelays: [],
    ageDays: 8,
    etag: '"e-1"',
    refreshes: ["put-object"],
  },
  {
    name: "a create-only conflict whose old archive cannot be refreshed",
    uploadExit: 254,
    remoteBytes: "reviewed bytes",
    readbackFailures: 0,
    readbackError: "",
    expectedDelays: [],
    ageDays: 8,
    refresh: "denied",
    refreshes: Array.from({ length: 7 }, () => "cp"),
    refreshDelays: [1000, 2000, 4000, 8000, 16_000, 32_000],
    failure: "Reused archive was not refreshed (upload exit 254)",
  },
  {
    name: "a refresh that keeps the ETag a delete would match",
    uploadExit: 254,
    remoteBytes: "reviewed bytes",
    readbackFailures: 0,
    readbackError: "",
    expectedDelays: [],
    ageDays: 8,
    refresh: "same-etag",
    refreshes: Array.from({ length: 7 }, () => "cp"),
    refreshDelays: [1000, 2000, 4000, 8000, 16_000, 32_000],
    failure: "Reused archive was not refreshed (upload exit 0)",
  },
  {
    name: "a fresh upload, whose age needs no reading",
    uploadExit: 0,
    remoteBytes: "reviewed bytes",
    readbackFailures: 0,
    readbackError: "",
    expectedDelays: [],
    ageDays: 8,
  },
])("requires exact immutable readback after $name", async (fixture) => {
  const root = await mkdtemp(path.join(tmpdir(), "immutable-archive-test-"));
  try {
    const source = path.join(root, "source.json");
    const remote = path.join(root, "remote.json");
    const log = path.join(root, "calls.log");
    const state = path.join(root, "state");
    await Bun.write(
      state,
      `${new Date(Date.now() - (fixture.ageDays ?? 0) * 86_400_000).toISOString()}\t${fixture.etag ?? '"e"'}\n`,
    );
    const encode = (value: string) =>
      fixture.compressed === true ? zstdCompressSync(value) : value;
    await Bun.write(source, encode("reviewed bytes"));
    await Bun.write(remote, encode(fixture.remoteBytes));
    const aws = path.join(root, "aws");
    await Bun.write(
      aws,
      `#!/bin/sh
set -eu
test -z "\${OP_SERVICE_ACCOUNT_TOKEN:-}"
test -z "\${AWS_SESSION_TOKEN:-}"
test "$AWS_DEFAULT_REGION" = "us-east-1"
test "$AWS_REQUEST_CHECKSUM_CALCULATION" = "WHEN_REQUIRED"
test "$AWS_RESPONSE_CHECKSUM_VALIDATION" = "WHEN_REQUIRED"
printf '%s\\n' "$*" >> "$FIXTURE_LOG"
refresh() {
  test "$FIXTURE_REFRESH" = "same-etag" && set -- '"e"'
  printf '%s\\t%s\\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$1" > "$FIXTURE_STATE"
}
if [ "$2" = "put-object" ]; then
  case "$*" in *--if-none-match*)
    if [ "$(grep -c -e '--if-none-match' "$FIXTURE_LOG")" -le "$FIXTURE_UPLOAD_FAILURES" ]; then
      printf '%s\\n' "$FIXTURE_UPLOAD_ERROR" >&2
      exit 254
    fi
    exit "$FIXTURE_UPLOAD_EXIT" ;;
  esac
  refresh '"e"'
  exit 0
fi
if [ "$2" = "head-object" ]; then cat "$FIXTURE_STATE"; exit 0; fi
if [ "$2" = "cp" ] && [ "$3" = "$FIXTURE_SOURCE" ]; then
  grep -q 'multipart_threshold = 1$' "$AWS_CONFIG_FILE"
  test "$FIXTURE_REFRESH" = "denied" && exit 254
  refresh '"e-1"'
  exit 0
fi
if [ "$(grep -c '^s3 cp s3:' "$FIXTURE_LOG")" -le "$FIXTURE_READBACK_FAILURES" ]; then
  printf '%s\\n' "$FIXTURE_READBACK_ERROR" >&2
  exit 1
fi
cp "$FIXTURE_REMOTE" "$4"
`,
    );
    await chmod(aws, 0o755);
    const hex = createHash("sha256").update("reviewed bytes").digest("hex");
    const input = {
      file: source,
      readback: path.join(root, "readback.json"),
      digest: `sha256:${hex}`,
      uri:
        fixture.compressed === true
          ? `s3://delivery-artifacts/sites/example/${hex}.tar.zst`
          : `s3://delivery-artifacts/example/${hex}.json`,
    };
    const child = Bun.spawn(
      [
        process.execPath,
        "--eval",
        `import {publishImmutableArchive} from ${JSON.stringify(new URL("immutable-archive.ts", import.meta.url).pathname)};
          Bun.sleep = async (ms) => console.error("retry-delay-ms=" + ms);
          await publishImmutableArchive(${JSON.stringify(input)});`,
      ],
      {
        env: {
          ...Bun.env,
          PATH: `${root}:${Bun.env["PATH"] ?? ""}`,
          FIXTURE_LOG: log,
          FIXTURE_REMOTE: remote,
          FIXTURE_SOURCE: source,
          FIXTURE_STATE: state,
          FIXTURE_REFRESH: fixture.refresh ?? "",
          FIXTURE_UPLOAD_EXIT: String(fixture.uploadExit),
          FIXTURE_UPLOAD_FAILURES: String(fixture.uploadFailures ?? 0),
          FIXTURE_UPLOAD_ERROR: uploadServerError,
          FIXTURE_READBACK_FAILURES: String(fixture.readbackFailures),
          FIXTURE_READBACK_ERROR: fixture.readbackError,
          DELIVERY_ARCHIVE_PUBLISHER_ACCESS_KEY_ID: "test-only",
          DELIVERY_ARCHIVE_PUBLISHER_SECRET_ACCESS_KEY: "test-only",
          OP_SERVICE_ACCOUNT_TOKEN: "test-only",
          AWS_SESSION_TOKEN: "test-only",
        },
        stdout: "pipe",
        stderr: "pipe",
        windowsHide: true,
      },
    );
    const [status, stderr] = await Promise.all([
      child.exited,
      new Response(child.stderr).text(),
    ]);
    expect(status === 0, stderr).toBe(fixture.failure === undefined);
    if (fixture.failure !== undefined)
      expect(stderr).toContain(fixture.failure);
    const callLog = await Bun.file(log).text();
    const calls = callLog.split("\n");
    expect(calls[0]).toMatch(/^s3api put-object .* --if-none-match \* /u);
    expect(calls.filter((call) => isUpload(call))).toHaveLength(
      (fixture.uploadFailures ?? 0) + 1,
    );
    expect(calls.filter((call) => call.startsWith("s3 cp s3:"))).toHaveLength(
      fixture.expectedDelays.length + 1,
    );
    expect(
      calls
        .filter((call) => !isUpload(call))
        .filter((call) => /put-object|copy-object|^s3 cp \//u.test(call))
        .map((call) => call.split(" ")[1]),
    ).toEqual(fixture.refreshes ?? []);
    expect(stderr.match(/retry-delay-ms=\d+/gu) ?? []).toEqual(
      [...fixture.expectedDelays, ...(fixture.refreshDelays ?? [])].map(
        (ms) => `retry-delay-ms=${String(ms)}`,
      ),
    );
  } finally {
    await rm(root, { recursive: true });
  }
});

test("an archive key ends in its exact content digest, including a Git source's commit tarball", () => {
  const hex = "a".repeat(64);
  const digest = `sha256:${hex}`;
  expect(
    immutableArchiveKey(
      `s3://delivery-artifacts/sites/wiki-sjer-red/${hex}.tar.zst`,
      digest,
    ),
  ).toBe(`sites/wiki-sjer-red/${hex}.tar.zst`);
  for (const wrong of [
    `tofu/wiki-sjer-red/${hex}`,
    `sites/wiki-sjer-red/${"b".repeat(64)}`,
  ])
    expect(() =>
      immutableArchiveKey(`s3://delivery-artifacts/${wrong}.tar.zst`, digest),
    ).toThrow("exact content digest");
  for (const suffix of [".json", ".tar", ".tgz", ".tar.gz"])
    expect(
      immutableArchiveKey(
        `s3://delivery-artifacts/sources/adyanth/cloudflare-operator/${hex}${suffix}`,
        digest,
      ),
    ).toBe(`sources/adyanth/cloudflare-operator/${hex}${suffix}`);
  expect(() =>
    immutableArchiveKey(
      `s3://delivery-artifacts/sources/x/${"b".repeat(64)}.tar.gz`,
      digest,
    ),
  ).toThrow("exact content digest");
  expect(() =>
    immutableArchiveKey(`s3://other-bucket/sources/x/${hex}.tar.gz`, digest),
  ).toThrow("Invalid immutable archive target");
  expect(() =>
    immutableArchiveKey(`s3://delivery-artifacts/sources/x/${hex}.zip`, digest),
  ).toThrow("exact content digest");
});
