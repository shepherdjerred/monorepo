/**
 * mulberry32 — tiny seeded PRNG so fuzz corpora are reproducible.
 */
export function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d_2b_79_f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/**
 * Apply 1..3 seeded delete/duplicate/insert splices to `input`.
 */
export function mutateText(
  input: string,
  alphabet: string,
  random: () => number,
): string {
  let mutated = input;
  const operations = 1 + Math.floor(random() * 3);
  for (let step = 0; step < operations; step++) {
    const at = Math.floor(random() * (mutated.length + 1));
    const to = Math.min(mutated.length, at + Math.floor(random() * 24));
    const roll = random();
    if (roll < 0.4) {
      mutated = mutated.slice(0, at) + mutated.slice(to);
    } else if (roll < 0.7) {
      mutated =
        mutated.slice(0, at) +
        mutated.slice(at, to) +
        mutated.slice(at, to) +
        mutated.slice(to);
    } else {
      const character = alphabet[Math.floor(random() * alphabet.length)] ?? "?";
      mutated = mutated.slice(0, at) + character + mutated.slice(at);
    }
  }
  return mutated;
}
