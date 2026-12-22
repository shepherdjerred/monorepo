/** Retained candidate decisions remain hashed in their original record, but grant no physical authority. */
export function publicationPhysicalSnapshot<
  T extends { subtitleHistory: unknown },
>(asset: T) {
  const { subtitleHistory: _history, ...physical } = asset;
  return physical;
}
