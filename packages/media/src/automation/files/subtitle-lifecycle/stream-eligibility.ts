import type { MediaProbe } from "#filesystem/media-tools.ts";
import { canonicalLanguage } from "#domain/quality-guide/language.ts";

export function embeddedLanguage(language = ""): "en" | "zh-Hans" | null {
  if (canonicalLanguage(language) === "en") return "en";
  return ["zh", "zho", "chi", "zh-Hans", "zh-CN"].includes(language)
    ? "zh-Hans"
    : null;
}

export function usableSubtitleStream(
  stream: MediaProbe["streams"][number],
): boolean {
  return (
    stream.codec_type === "subtitle" &&
    stream.disposition?.comment !== 1 &&
    !/\b(?:commentary|commentaries|signs(?: and songs)? only)\b/iu.test(
      stream.tags?.title ?? "",
    ) &&
    !(
      stream.disposition?.forced !== 1 &&
      /\bforced\b/iu.test(stream.tags?.title ?? "")
    ) &&
    embeddedLanguage(stream.tags?.language) !== null
  );
}
