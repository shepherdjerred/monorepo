/** What every browser test of these pages does around each case. */
import { beforeEach, expect, vi } from "vitest";
import { page } from "vitest/browser";

/** A wide window, and no console error: React reports bad markup there. */
export function quietDesktop(): void {
  beforeEach(async () => {
    const errors = vi.spyOn(console, "error");
    await page.viewport(1440, 900);
    return () => {
      expect(errors).not.toHaveBeenCalled();
      errors.mockRestore();
    };
  });
}
