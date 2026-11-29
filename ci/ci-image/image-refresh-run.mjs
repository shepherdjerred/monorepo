// This entrypoint is baked into the immutable runner image. The input is
// written by the separately authenticated verifier and mounted read-only.
const input = JSON.parse(await Bun.file("/verified/image-refresh.json").text());
const { runProtectedImageRefresh } =
  await import("/workspace/source/scripts/ci/image-refresh/protected-image-refresh.ts");
const result = await runProtectedImageRefresh(input);
const receipt = `DELIVERY_JOB_RESULT_V1=${JSON.stringify(result)}\n`;
if (Buffer.byteLength(receipt) > 1024 * 1024)
  throw new Error("Image refresh receipt exceeds 1 MiB");
process.stdout.write(receipt);
