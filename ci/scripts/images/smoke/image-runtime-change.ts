/** Compare a candidate against the previously qualified runtime content. */
export async function classifyRuntimeChange(
  options: {
    readonly image: string;
    readonly pinnedDigest: string;
    readonly candidateFingerprint: string;
  },
  getRuntimeFingerprint: (image: string) => Promise<string | undefined>,
): Promise<"content-unchanged" | "pin-unresolvable-bumped" | "bumped"> {
  const { image, pinnedDigest, candidateFingerprint } = options;
  const oldFingerprint = await getRuntimeFingerprint(
    `${image}@${pinnedDigest}`,
  );
  if (oldFingerprint === undefined) return "pin-unresolvable-bumped";
  return oldFingerprint === candidateFingerprint
    ? "content-unchanged"
    : "bumped";
}
