/**
 * Why a release that states no year cannot be tied to one catalog title, or
 * null when it can. Titles are compared after normalization.
 */
export function unconfirmedYear(
  media: {
    kind: string;
    year: number | null;
    seriesYear?: number;
    seriesTitleDistinct?: boolean;
  },
  release: { year: number | null; title: string; catalogTitle: string },
) {
  if (media.kind === "movie")
    return media.year === null || release.year === null
      ? "movie_year_unconfirmed"
      : null;
  if (media.seriesYear === undefined) return "series_year_unconfirmed";
  if (release.year !== null) return null;
  // Only the title TMDB files the series under is known to be distinct; an
  // alias such as a translated name still needs its year.
  return media.seriesTitleDistinct === true &&
    release.title === release.catalogTitle
    ? null
    : "series_year_unconfirmed";
}
