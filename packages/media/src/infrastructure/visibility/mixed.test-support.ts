export function mixedVisibilityFileNames(attemptId: string) {
  // A raw e-prefixed UUID can be parsed as another episode token.
  return [
    `Coastlines.S01E01E02.fixture-${attemptId}.mkv`,
    `Coastlines.S01E03.fixture-${attemptId}.mkv`,
  ];
}
