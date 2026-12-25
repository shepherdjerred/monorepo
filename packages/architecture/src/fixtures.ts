import {
  flattenLayerPath,
  type ResolvedArchitecture,
} from "#src/definition.ts";

/**
 * Which rule each negative fixture proves, by rule name.
 *
 * A fixture whose name up to the first dot is a rule's name proves that rule.
 * Rule names contain no dot, so this can never be ambiguous. Otherwise the
 * fixture starts with `<flattened from layer>-` for a boundary, or with
 * `owned-<rule name>-` for an owner. Those prefixes overlap when layers nest or
 * share a prefix (`explore-` starts `explore-match-`), and a fixture that fits
 * two rules is refused, not guessed at: it would seem to prove both.
 *
 * Throws for a rule without a fixture and for a fixture without a rule.
 */
export function assignFixtures(
  architecture: ResolvedArchitecture,
  fixtureRoot: string,
  fixtureFiles: readonly string[],
): ReadonlyMap<string, readonly string[]> {
  const rules = [
    ...architecture.boundaries.map(({ name, from }) => ({
      name,
      label: `boundary "${name}"`,
      prefix: `${flattenLayerPath(from)}-`,
    })),
    ...architecture.owners.map(({ name }) => ({
      name,
      label: `owner "${name}"`,
      prefix: `owned-${name}-`,
    })),
  ];
  const assigned = new Map<string, string[]>(
    rules.map(({ name }) => [name, []]),
  );
  for (const file of fixtureFiles) {
    const named = assigned.get(file.split(".", 1)[0] ?? file);
    if (named !== undefined) {
      named.push(file);
      continue;
    }
    const [rule, ...others] = rules.filter(({ prefix }) =>
      file.startsWith(prefix),
    );
    if (rule === undefined) {
      throw new Error(
        `fixture ${fixtureRoot}/${file} does not match any boundary or owner; name it <rule>.ts, or start it with one of ${rules.map(({ prefix }) => prefix).join(", ")}`,
      );
    }
    if (others.length > 0) {
      throw new Error(
        `fixture ${fixtureRoot}/${file} matches ${[rule, ...others].map(({ label }) => label).join(" and ")}; name it after the rule it proves, as in ${fixtureRoot}/${rule.name}.ts`,
      );
    }
    assigned.get(rule.name)?.push(file);
  }
  for (const { name, label, prefix } of rules) {
    if (assigned.get(name)?.length === 0) {
      throw new Error(
        `${label} has no negative fixture; add ${fixtureRoot}/${prefix}<what-it-does>.ts or ${fixtureRoot}/${name}.ts`,
      );
    }
  }
  return assigned;
}
