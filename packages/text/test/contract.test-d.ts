/**
 * Compile-time contract type pins for `@shepherdjerred/text`.
 *
 * Executed by `bunx turbo run typecheck --filter=@shepherdjerred/text`
 * (`tsrs --noEmit`). Pins all public grapheme-safe string utility signatures.
 */

import { expectTypeOf } from "vitest";
import {
  chunkGraphemes,
  escapeHtml,
  graphemePrefix,
  slugify,
  truncate,
  type DEFAULT_TRUNCATION_INDICATOR,
  type firstGraphemes,
  type SlugifyOptions,
  type truncateGraphemes,
} from "@shepherdjerred/text";

export function assertTextContracts(): void {
  expectTypeOf<typeof DEFAULT_TRUNCATION_INDICATOR>().toEqualTypeOf<"…">();

  expectTypeOf<typeof graphemePrefix>().toEqualTypeOf<
    (text: string, maxLength: number) => string
  >();
  expectTypeOf<typeof truncateGraphemes>().toEqualTypeOf<
    (text: string, maxLength: number, indicator?: string) => string
  >();
  expectTypeOf<typeof truncate>().toEqualTypeOf<
    (text: string, maxLength: number, indicator?: string) => string
  >();
  expectTypeOf<typeof escapeHtml>().toEqualTypeOf<(value: string) => string>();
  expectTypeOf<typeof slugify>().toEqualTypeOf<
    (value: string, options?: SlugifyOptions) => string
  >();
  expectTypeOf<typeof firstGraphemes>().toEqualTypeOf<
    (text: string, count: number) => string
  >();
  expectTypeOf<typeof chunkGraphemes>().toEqualTypeOf<
    (text: string, maxLength: number) => string[]
  >();
}

export function assertInvalidTextInputsRejected(options: SlugifyOptions): void {
  // @ts-expect-error — graphemePrefix requires maxLength
  graphemePrefix("hello");

  // @ts-expect-error — truncate requires string text
  truncate(42, 10);

  // @ts-expect-error — chunkGraphemes requires numeric maxLength
  chunkGraphemes("hello", "5");

  // @ts-expect-error — escapeHtml requires string input
  escapeHtml(null);

  // @ts-expect-error — SlugifyOptions rejects unknown keys
  slugify("hello", { separator: "_" });

  // @ts-expect-error — SlugifyOptions properties are readonly
  options.maxLength = 20;
}
