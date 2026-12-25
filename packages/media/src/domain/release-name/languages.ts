const LANGUAGES: readonly (readonly [string, RegExp])[] = [
  ["en", /\b(?:eng?|english)\b/giu],
  ["ja", /\b(?:jpn?|jap|japanese)\b/giu],
  ["zh", /\b(?:chi|chs|cht|mandarin|cantonese|chinese)\b/giu],
  ["ko", /\b(?:kor|korean)\b/giu],
  ["ru", /\b(?:rus?|russian)\b/giu],
  ["it", /\b(?:ita|italian)\b/giu],
  ["fr", /\b(?:fre|fra|french|truefrench|vff|vfq|vfi|vf2)\b/giu],
  ["de", /\b(?:ger|german|deutsch)\b/giu],
  ["es", /\b(?:spa|esp|spanish|castellano|espa[nñ]ol|latino)\b/giu],
  ["pt", /\b(?:por|portuguese|dublado|pt[-_. ]?br)\b/giu],
  ["pl", /\b(?:pol|polish|lektor|dubbing[-_. ]pl)\b/giu],
  ["hi", /\b(?:hin|hindi)\b/giu],
  ["ta", /\b(?:tam|tamil)\b/giu],
  ["te", /\b(?:tel|telugu)\b/giu],
  ["ml", /\bmalayalam\b/giu],
  ["uk", /\b(?:ukr|ukrainian)\b/giu],
  ["hu", /\b(?:hun|hungarian)\b/giu],
  ["cs", /\b(?:cze|czech)\b/giu],
  ["nl", /\b(?:dutch|flemish)\b/giu],
  ["sv", /\bswedish\b/giu],
  ["da", /\bdanish\b/giu],
  ["no", /\bnorwegian\b/giu],
  ["fi", /\bfinnish\b/giu],
  ["tr", /\b(?:tur|turkish)\b/giu],
  ["ar", /\b(?:ara|arabic)\b/giu],
  ["he", /\b(?:heb|hebrew)\b/giu],
  ["th", /\b(?:tha|thai)\b/giu],
  ["el", /\b(?:gre|greek)\b/giu],
  ["vi", /\b(?:vie|vietnamese)\b/giu],
  ["lv", /\b(?:lav|latvian)\b/giu],
];

/**
 * The spoken languages a name lists, or none when it does not settle them:
 * "MULTi" and "Dual Audio" promise more languages than they name. Subtitle
 * languages are not spoken ones.
 */
export function statedLanguages(text: string): string[] {
  if (/\b(?:multi|dual|dubs?|dl)\b(?![-_. ]+sub)/iu.test(plain(text)))
    return [];
  const spoken = withoutSubtitles(plain(text));
  return LANGUAGES.flatMap(([code, pattern]) =>
    [...spoken.matchAll(pattern)].some(([word]) => !ordinaryWord(word))
      ? [code]
      : [],
  );
}

/** "The Tam Turbulence" is an episode; Tamil sound is written "TAM" or "Tamil". */
function ordinaryWord(word: string): boolean {
  return /^(?:Tam|Tel|Pol|Por|Hun|Tur|Ara|Lav|Tha|Vie|En|Fra|Rus|Hin|Heb)$/u.test(
    word,
  );
}

/** Drops "ENG SUBS" and "Subs Ita Eng", whose languages are only read. */
function withoutSubtitles(text: string): string {
  const words = text.split(/(?=[-_. ,/+&:()[\]])/u);
  let listing = false;
  return words
    .filter((word, index) => {
      if (isSubtitle(word)) {
        listing = true;
        return false;
      }
      // The list ends with its bracket, or at a word that is no language.
      if (/^[()[\]]/u.test(word) || !isLanguage(word)) listing = false;
      return !listing && !isSubtitle(words[index + 1] ?? "");
    })
    .join("");
}

function isSubtitle(word: string): boolean {
  return /^\W?(?:(?:[em]|multi)?sub(?:s|bed|titles?)?|vost\w*)$/iu.test(word);
}

function isLanguage(word: string): boolean {
  return LANGUAGES.some(([, pattern]) => word.search(pattern) !== -1);
}

/** "WEB-DL" holds a "DL", which alone means dual language in German names. */
function plain(text: string): string {
  return text.replaceAll(/\bweb[-_. ]?dl\b/giu, "webdl");
}
