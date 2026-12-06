import { format } from "oxfmt";

/** Write a generated file formatted with the repository's oxfmt config. */
export async function writeFormatted(
  path: string,
  text: string,
): Promise<void> {
  const result = await format(path, text, {
    printWidth: 80,
    sortPackageJson: false,
  });
  if (result.errors.length > 0) {
    throw new Error(
      `oxfmt failed for ${path}: ${result.errors.map((error) => error.message).join("; ")}`,
    );
  }
  await Bun.write(path, result.code);
}
