import { format, resolveConfig } from "prettier";

/** Write a generated file formatted with the repository's Prettier config. */
export async function writeFormatted(
  path: string,
  text: string,
): Promise<void> {
  const config = await resolveConfig(path);
  await Bun.write(path, await format(text, { ...config, filepath: path }));
}
