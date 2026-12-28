type Options = { update: boolean; allowNewClones: Set<string> };

const ALLOW = "--allow-new-clones=";

export function parseArguments(argv: string[], languages: string[]): Options {
  const allowNewClones = new Set<string>();
  let update = false;
  for (const argument of argv) {
    if (argument === "--update") {
      update = true;
    } else if (argument.startsWith(ALLOW)) {
      const language = argument.slice(ALLOW.length);
      if (!languages.includes(language)) {
        throw new Error(
          `${argument}: the language must be one of ${languages.join(", ")}`,
        );
      }
      allowNewClones.add(language);
    } else {
      throw new Error(`unknown argument ${argument}`);
    }
  }
  if (!update && allowNewClones.size > 0) {
    throw new Error("--allow-new-clones only applies to --update");
  }
  return { update, allowNewClones };
}

/** A baseline no configured language reads would never be checked again. */
export function unownedBaselines(files: string[], owned: string[]): string[] {
  return files
    .filter((file) => !owned.includes(file))
    .map((file) => `FAIL: no configured language owns ${file}; delete it`);
}
