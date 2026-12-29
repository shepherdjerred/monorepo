type Asset = {
  readonly fileName: string;
  readonly source: string | Uint8Array;
};

// Check the emitted file. Even a JavaScript import can change which CSS
// chunk reaches the browser first.
export function checkClientCss(assets: readonly Asset[]): void {
  const sheets = assets.filter((asset) => asset.fileName.endsWith(".css"));
  if (sheets.length === 0) throw new Error("Media built no client stylesheet");
  for (const { fileName: sheet, source } of sheets) {
    const css =
      typeof source === "string" ? source : new TextDecoder().decode(source);
    const first = /@layer\s+([^\s,;{]+)/u.exec(
      css.replaceAll(/\/\*[\s\S]*?\*\//gu, ""),
    )?.[1];
    if (first !== "reset") {
      throw new Error(
        `${sheet} starts with layer ${first ?? "(missing)"}. Import styles/index.css first in src/client/main.tsx so reset comes first.`,
      );
    }
    if (css.includes("light-dark("))
      throw new Error(`${sheet} contains untransformed light-dark()`);
    if (/https?:\/\//u.test(css))
      throw new Error(`${sheet} contains an external URL`);
  }
}
