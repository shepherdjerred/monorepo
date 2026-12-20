import path from "node:path";
import type { RenovateSourceLookup } from "./ranking-report-schema.ts";

const MISE_FILE = ".mise.toml";
const DOTFILES_MISE_FILE =
  "packages/dotfiles/private_dot_config/mise/config.toml";

export async function readScopedMiseDeclarations(
  repoDir: string,
): Promise<RenovateSourceLookup[]> {
  const [mise, dotfilesMise] = await Promise.all([
    Bun.file(path.join(repoDir, MISE_FILE)).text(),
    Bun.file(path.join(repoDir, DOTFILES_MISE_FILE)).text(),
  ]);
  // When mise cannot infer a datasource, the lookup report omits currentValue.
  // Recover the declarations required by the exact rules from the scanned files.
  const lookups: RenovateSourceLookup[] = [];
  const dotnet = /^dotnet\s*=\s*"(\d+\.\d+\.\d+)"\s*$/mu.exec(mise)?.[1];
  if (dotnet !== undefined) {
    lookups.push({
      manager: "mise",
      filePath: MISE_FILE,
      dependency: {
        depName: "dotnet",
        currentValue: dotnet,
        skipReason: "unsupported-datasource",
      },
    });
  }
  if (/^java\s*=\s*"lts"\s*$/mu.test(dotfilesMise)) {
    lookups.push({
      manager: "mise",
      filePath: DOTFILES_MISE_FILE,
      dependency: {
        depName: "java",
        currentValue: "lts",
        skipReason: "unsupported-datasource",
      },
    });
  }
  return lookups;
}
