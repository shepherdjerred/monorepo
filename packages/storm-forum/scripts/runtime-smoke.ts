import assert from "node:assert/strict";
import { mkdir, unlink, rmdir } from "node:fs/promises";
import { NativeConnection } from "@temporalio/worker";
import { createForumConfig, forumManifest } from "#src/config.ts";
import { MinecraftStatusSchema } from "#src/minecraft-cache.ts";
import { publicQueryContract } from "#src/minecraft-query.ts";
import { forumNativeObservation } from "@shepherdjerred/ops-model/forum/native-observation.ts";
assert.equal(publicQueryContract.schemaVersion, 2);
MinecraftStatusSchema.parse(
  await Bun.file("/opt/storm-forum/test/fixtures/minecraft-status.json").json(),
);
assert.equal(typeof NativeConnection.connect, "function");
assert.equal(await createForumConfig().value("registrationEnabled"), true);
assert.equal(
  await Bun.file("/app/forum/src/XF.php").exists(),
  false,
  "Public image must not contain licensed XenForo",
);
const execute = async (args: string[], env: Record<string, string> = {}) => {
  const child = Bun.spawn(args, {
    env: {
      ...Bun.env,
      FIXTURE_XENFORO_VERSION: forumManifest.xenforoVersion,
      ...env,
    },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  assert.equal(exitCode, 0, stderr);
  return stdout;
};
for (const file of new Bun.Glob(
  "{addon,runtime,test,themes}/**/*.php",
).scanSync("/opt/storm-forum")) {
  await execute(["php", "-l", `/opt/storm-forum/${file}`]);
}
const phpManifest = JSON.parse(
  await execute([
    "php",
    "-r",
    "echo json_encode((require '/opt/storm-forum/runtime/manifest.php')(), JSON_THROW_ON_ERROR);",
  ]),
) as unknown;
assert.deepEqual(
  phpManifest,
  forumManifest,
  "PHP and TypeScript must consume the same neutral dependency policy and product manifest",
);
const assetsRevisionOutput = await execute([
  "php",
  "-r",
  String.raw`require '/opt/storm-forum/addon/Storm/Forum/Service/ThemeCatalog.php'; echo \Storm\Forum\Service\ThemeCatalog::assetsRevision();`,
]);
assert.match(
  assetsRevisionOutput.trim(),
  /^[a-f0-9]{12}$/,
  "Storm theme runtime asset revision must be a 12-char hex digest",
);
await execute(["php", "/opt/storm-forum/test/error-scrubber.php"]);
await execute(["php", "/opt/storm-forum/test/error-details.php"]);
await execute(["php", "/opt/storm-forum/test/error-attribution.php"]);
await execute(["php", "/opt/storm-forum/test/missing-records.php"]);
await execute(["php", "/opt/storm-forum/test/unreadable-files.php"]);
await execute(["php", "/opt/storm-forum/test/recovery-and-catalog.php"]);
await execute(["php", "/opt/storm-forum/test/strict-types.php"]);
await execute(["php", "/opt/storm-forum/test/minecraft.php"]);
for (const [setup, expectedStatus] of [
  ["putenv('DELIVERY_FORUM_OBSERVATION_TOKEN');", 503],
  ["putenv('DELIVERY_FORUM_OBSERVATION_TOKEN=' . str_repeat('a', 40));", 401],
  [
    "putenv('DELIVERY_FORUM_OBSERVATION_TOKEN=' . str_repeat('a', 40)); $_SERVER['HTTP_AUTHORIZATION']='Bearer ' . str_repeat('a', 40); $_SERVER['REQUEST_METHOD']='POST';",
    405,
  ],
] as const) {
  const observation = await execute([
    "php",
    "-r",
    `${setup} ob_start(); require '/opt/storm-forum/runtime/delivery-status.php'; ob_end_clean(); echo http_response_code();`,
  ]);
  assert.equal(
    Number(observation),
    expectedStatus,
    "Observer must fail closed before any installed DB read",
  );
}
// Exercise the real observer PHP and fixed native recipe against a synthetic
// XF bootstrap that closes buffers, as the deployed legacy runtime does.
await mkdir("/app/forum/src", { recursive: true });
try {
  await Bun.write(
    "/app/forum/src/XF.php",
    Bun.file("/opt/storm-forum/test/fixtures/observation-xf.php"),
  );
  await Bun.write("/app/forum/.storm-assembly", "a".repeat(64));
  const expected = {
    schemaVersion: 1,
    state: "installed",
    xenforoVersion: forumManifest.xenforoVersion,
    bundleSha256: "a".repeat(64),
    maintenance: false,
    releaseLock: false,
  };
  for (const args of [
    [...forumNativeObservation.command],
    [
      "php",
      "-r",
      "putenv('DELIVERY_FORUM_OBSERVATION_TOKEN=' . str_repeat('a', 40)); $_SERVER['HTTP_AUTHORIZATION']='Bearer ' . str_repeat('a', 40); $_SERVER['REQUEST_METHOD']='GET'; ob_start(); require '/opt/storm-forum/runtime/delivery-status.php';",
    ],
  ])
    assert.deepEqual(
      JSON.parse(await execute(args)),
      expected,
      "Installed observer must survive XF closing the caller's output buffers",
    );
  assert.deepEqual(
    JSON.parse(
      await execute(["php", "/opt/storm-forum/runtime/installed.php"]),
    ),
    { state: "installed", xenforoVersion: forumManifest.xenforoVersion },
  );
  // The template count reaches the probe as an int or as text.
  const credentials = Object.fromEntries(
    [
      "MAIL_SMTP_USERNAME",
      "MAIL_SMTP_PASSWORD",
      "TURNSTILE_SITE_KEY",
      "TURNSTILE_SECRET_KEY",
    ].map((name) => [name, "fixture"]),
  );
  for (const [count, ready] of [
    ["2", "ready"],
    ['"2"', "ready"],
    ["1", "not ready"],
    ['"1"', "not ready"],
    ["false", "not ready"],
  ] as const) {
    assert.equal(
      await execute(["php", "/opt/storm-forum/runtime/ready.php"], {
        ...credentials,
        FIXTURE_TEMPLATE_COUNT: count,
      }),
      ready,
      `Readiness with a template count of ${count}`,
    );
  }
  assert.equal(
    await execute(["php", "/opt/storm-forum/runtime/recovery-verify.php"], {
      FIXTURE_TEMPLATE_COUNT: '"2"',
    }),
    "verified\n",
  );
} finally {
  await unlink("/app/forum/src/XF.php");
  await unlink("/app/forum/.storm-assembly");
  await rmdir("/app/forum/src");
}
assert.equal(
  await Bun.file("/app/forum/src/XF.php").exists(),
  false,
  "Synthetic observation fixture must not remain in the published runtime",
);
const extensions = await execute(["php", "-m"]);
for (const extension of [
  "mysqli",
  "gd",
  "zip",
  "intl",
  "exif",
  "mbstring",
  "openssl",
  "Zend OPcache",
]) {
  assert.ok(
    extensions.includes(extension),
    `Missing PHP extension: ${extension}`,
  );
}
// Last, because it leaves an assembled application behind.
await execute(["php", "/opt/storm-forum/test/assembly.php"]);
process.stdout.write(
  "Owned runtime, PHP syntax, Temporal core, and licensed-content exclusion checks passed.\n",
);
