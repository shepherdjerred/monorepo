/** Words that begin the technical part of a TV release name. */
const TECHNICAL = new Set(
  "480p 576p 720p 1080p 2160p amzn nf dsnp atvp hmax hulu pcok pmtp web web-dl webdl webrip bluray repack repack2 repack3 proper rerip multi dual hybrid uhd 10bit 8bit".split(
    " ",
  ),
);
/**
 * Words that change which file this is, so they are never taken for part of an
 * episode's title: spoken languages, added subtitles and other cuts.
 */
const MEANINGFUL = new Set(
  "french truefrench vff vfq vostfr german deutsch italian ita spanish espanol castellano latino portuguese dublado polish lektor russian rus hindi tamil telugu malayalam korean kor japanese jpn chinese chi mandarin cantonese swedish danish norwegian nordic finnish dutch flemish hungarian czech turkish arabic hebrew thai greek ukrainian dubbed dub subbed subs sub hardsub hardcoded hc extended uncut uncensored unrated remastered commentary extras sample season".split(
    " ",
  ),
);

/**
 * The technical words after a TV release's season or episode number, without
 * the episode's own title, the year or a season pack's "COMPLETE" that may
 * stand in front of them. Null when a word there could mean something else, or
 * when a technical word is not a known one.
 */
export function technicalSceneWords(
  words: readonly string[],
  marker: string,
  known: ReadonlySet<string>,
): string[] | null {
  const found = words.findIndex((word) => TECHNICAL.has(word));
  if (found === -1) return null;
  // "REAL.PROPER" is a revision; "The Real Thing" is a title.
  const start =
    words[found - 1] === "real" &&
    /^(?:proper|repack)/u.test(words[found] ?? "")
      ? found - 1
      : found;
  const allowed = (word: string) =>
    /E\d/iu.test(marker)
      ? !MEANINGFUL.has(word) && !/^(?:s\d+)?(?:e\d+)+$/u.test(word)
      : /^(?:complete|(?:19|20)\d{2})$/u.test(word);
  const technical = words.slice(start);
  return words.slice(0, start).every((word) => allowed(word)) &&
    technical.every((word) => known.has(word))
    ? technical
    : null;
}
