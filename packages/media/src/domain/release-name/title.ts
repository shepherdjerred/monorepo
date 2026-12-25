export function normalizeMediaTitle(title: string): string {
  return title
    .normalize("NFKC")
    .toLowerCase()
    .replaceAll(/[\p{P}\p{S}]+/gu, " ")
    .replaceAll(/\s+/gu, " ")
    .trim();
}

/** One spelling for a title: "Pokémon" is "Pokemon", "Howl's" is "Howls", "&" is "and". */
export function titleSpelling(title: string): string {
  return normalizeMediaTitle(
    title
      .normalize("NFKD")
      .replaceAll(/\p{M}|\p{Cf}/gu, "")
      .replaceAll(/['’`´]/gu, "")
      .replaceAll("&", " and "),
  );
}

/** As Radarr and Sonarr compare titles, without the small words release names drop. */
export function titleKey(title: string): string {
  const spelling = titleSpelling(title);
  const key = spelling
    .replaceAll(/\b(?:the|an?|and)\b/gu, " ")
    .replaceAll(/\bpart(?=\d)/gu, "part ")
    .replaceAll(/\s+/gu, " ")
    .trim();
  return key === "" ? spelling : key;
}

/** Cuts written before the year: "Interstellar IMAX 2014". They are checked separately. */
const TRAILING_CUT =
  / (?:imax|open matte|remastered|extended(?: (?:cut|edition|version))?|unrated|uncut|(?:directors|final) cut|theatrical(?: cut)?|(?:extended )?collectors edition|\d+th anniversary(?: edition)?)$/u;

/** "Chicago PD" is "Chicago P.D.", and "Dandadan" is "Dan Da Dan". */
export function joinedTitle(title: string): string {
  return titleKey(title).replaceAll(" ", "");
}

/** Whether a release's title is one of these, also when it gives two: "Parasite AKA Gisaengchung". */
export function isTitle(release: string, titles: readonly string[]): boolean {
  const wanted = new Set(titles.map((title) => joinedTitle(title)));
  const spelling = titleSpelling(release);
  return [
    spelling,
    spelling.replace(TRAILING_CUT, ""),
    ...spelling.split(" aka "),
  ].some((title) => wanted.has(joinedTitle(title)));
}
