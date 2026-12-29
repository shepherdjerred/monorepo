export function parseSubcommandOrExitHelp(
  argv: readonly string[],
  defaultSubcommand: string,
  usageText: string,
): { readonly sub: string; readonly rest: string[] } {
  const [sub = defaultSubcommand, ...rest] = argv;
  if (
    sub === "-h" ||
    sub === "--help" ||
    sub === "help" ||
    rest.includes("-h") ||
    rest.includes("--help")
  ) {
    process.stdout.write(`${usageText}\n`);
    process.exit(0);
  }
  return { sub, rest };
}
