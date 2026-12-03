import { uniformInt } from "pure-rand/distribution/uniformInt";
import {
  xoroshiro128plus,
  xoroshiro128plusFromState,
} from "pure-rand/generator/xoroshiro128plus";
import type { PrngState } from "#engine/types/state.ts";

export function createPrngState(seed: number): PrngState {
  const gen = xoroshiro128plus(seed);
  const raw = gen.getState();
  return {
    s0: raw[0] ?? 1,
    s1: raw[1] ?? 2,
    s2: raw[2] ?? 3,
    s3: raw[3] ?? 4,
  };
}

export function nextPrngInt(
  prng: PrngState,
  minInclusive: number,
  maxInclusive: number,
): { readonly value: number; readonly nextPrng: PrngState } {
  const gen = xoroshiro128plusFromState([prng.s0, prng.s1, prng.s2, prng.s3]);
  const value = uniformInt(gen, minInclusive, maxInclusive);
  const raw = gen.getState();
  return {
    value,
    nextPrng: {
      s0: raw[0] ?? 1,
      s1: raw[1] ?? 2,
      s2: raw[2] ?? 3,
      s3: raw[3] ?? 4,
    },
  };
}

export function shuffleWithPrng<T>(
  items: readonly T[],
  prng: PrngState,
): { readonly items: readonly T[]; readonly nextPrng: PrngState } {
  const arr = [...items];
  const gen = xoroshiro128plusFromState([prng.s0, prng.s1, prng.s2, prng.s3]);
  for (let i = arr.length - 1; i > 0; i--) {
    const j = uniformInt(gen, 0, i);
    const a = arr[i];
    const b = arr[j];
    if (a !== undefined && b !== undefined) {
      arr[i] = b;
      arr[j] = a;
    }
  }
  const raw = gen.getState();
  return {
    items: arr,
    nextPrng: {
      s0: raw[0] ?? 1,
      s1: raw[1] ?? 2,
      s2: raw[2] ?? 3,
      s3: raw[3] ?? 4,
    },
  };
}
