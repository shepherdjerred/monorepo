import { format } from "oxfmt";

const OXFMT_OPTIONS = { printWidth: 80, sortPackageJson: false } as const;

export async function writeFormattedJson(
  destination: string,
  value: unknown,
): Promise<void> {
  const formatted = await format(
    destination,
    JSON.stringify(value),
    OXFMT_OPTIONS,
  );
  if (formatted.errors.length > 0) {
    throw new Error(
      `oxfmt failed for ${destination}: ${formatted.errors.map((error) => error.message).join("; ")}`,
    );
  }
  await Bun.write(destination, formatted.code);
}
