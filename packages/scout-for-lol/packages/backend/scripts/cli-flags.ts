export function optionalFlagValue(
  args: readonly string[],
  flag: string,
): string | undefined {
  const index = args.indexOf(flag);
  if (index === -1) {
    return undefined;
  }
  const value = args[index + 1];
  if (value === undefined || value.startsWith("--")) {
    throw new Error(`Missing value for ${flag}`);
  }
  return value;
}

export function requiredFlagValue(
  args: readonly string[],
  flag: string,
): string {
  const value = optionalFlagValue(args, flag);
  if (value === undefined) {
    throw new Error(`Missing required flag ${flag}`);
  }
  return value;
}
