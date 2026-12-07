import { describe, expect, test } from "vitest";

function channel(value: number): number {
  const scale = value / 255;
  return scale <= 0.04045 ? scale / 12.92 : ((scale + 0.055) / 1.055) ** 2.4;
}

function luminance(hex: string): number {
  const value = Number.parseInt(hex.slice(1), 16);
  const red = channel((value >> 16) & 255);
  const green = channel((value >> 8) & 255);
  const blue = channel(value & 255);
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

function contrast(left: string, right: string): number {
  const lighter = Math.max(luminance(left), luminance(right));
  const darker = Math.min(luminance(left), luminance(right));
  return (lighter + 0.05) / (darker + 0.05);
}

function parseTokens(css: string): Map<string, string> {
  const tokens = new Map<string, string>();
  const pattern = /--([a-z0-9-]+):([^;]+);/giu;
  for (const match of css.matchAll(pattern)) {
    const name = match[1];
    const value = match[2]?.trim();
    if (name !== undefined && value !== undefined && !tokens.has(name)) {
      tokens.set(name, value);
    }
  }
  return tokens;
}

function resolveColor(
  tokens: ReadonlyMap<string, string>,
  name: string,
): string {
  let current = name;
  for (let depth = 0; depth < 8; depth += 1) {
    const value = tokens.get(current);
    if (value === undefined) throw new Error(`Missing --${current}`);
    if (/^#[0-9a-f]{6}$/iu.test(value)) return value;
    const ref = /^var\(--([a-z0-9-]+)\)$/iu.exec(value);
    if (ref?.[1] === undefined) {
      throw new Error(`Token --${current} is not a hex color: ${value}`);
    }
    current = ref[1];
  }
  throw new Error(`Circular token reference for --${name}`);
}

describe("Studio Moss palette contrast", () => {
  test("styles.css imports generated-tokens.css and maps semantic tokens", async () => {
    const styles = await Bun.file(
      new URL("styles.css", import.meta.url),
    ).text();
    expect(styles).toContain('@import "./generated-tokens.css";');
    expect(styles).toContain("--color-brand: var(--facet-brand);");
    expect(styles).toContain(
      "--color-brand-action: var(--facet-brand-action);",
    );
    expect(styles).toContain("--color-background: var(--facet-canvas);");
    expect(styles).toContain("--color-surface: var(--facet-sidebar);");
    expect(styles).toContain("--priority-p1: var(--facet-priority-p1);");
    expect(styles).toContain("--due-this-week: var(--facet-due-this-week);");
  });

  test("text, priorities, due dates, and controls meet WCAG AA on both schemes", async () => {
    const generated = await Bun.file(
      new URL("generated-tokens.css", import.meta.url),
    ).text();
    const styles = await Bun.file(
      new URL("styles.css", import.meta.url),
    ).text();
    const wave4 = await Bun.file(new URL("wave4.css", import.meta.url)).text();
    const tokens = parseTokens(`${generated}\n${styles}\n${wave4}`);
    const pairs = [
      ["facet-text-light", "facet-canvas-light", 4.5],
      ["facet-text-secondary-light", "facet-canvas-light", 4.5],
      ["facet-text-tertiary-light", "facet-sidebar-light", 3],
      ["facet-brand-light", "facet-canvas-light", 4.5],
      ["facet-brand-light", "facet-brand-pill-light", 4.5],
      ["facet-check-light", "facet-brand-action-light", 4.5],
      ["facet-error-light", "facet-canvas-light", 4.5],
      ["facet-success-light", "facet-canvas-light", 4.5],
      ["facet-priority-p1-light", "facet-canvas-light", 4.5],
      ["facet-priority-p2-light", "facet-canvas-light", 4.5],
      ["facet-priority-p3-light", "facet-canvas-light", 4.5],
      ["facet-priority-p4-light", "facet-canvas-light", 4.5],
      ["facet-due-overdue-light", "facet-canvas-light", 4.5],
      ["facet-due-today-light", "facet-canvas-light", 4.5],
      ["facet-due-tomorrow-light", "facet-canvas-light", 4.5],
      ["facet-due-this-week-light", "facet-canvas-light", 4.5],
      ["facet-due-later-light", "facet-canvas-light", 4.5],
      ["facet-text-dark", "facet-canvas-dark", 4.5],
      ["facet-text-secondary-dark", "facet-sidebar-dark", 4.5],
      ["facet-brand-dark", "facet-canvas-dark", 4.5],
      ["facet-brand-dark", "facet-brand-pill-dark", 4.5],
      ["facet-check-dark", "facet-brand-action-dark", 4.5],
      ["facet-error-dark", "facet-sidebar-dark", 4.5],
      ["facet-success-dark", "facet-canvas-dark", 4.5],
      ["facet-priority-p1-dark", "facet-sidebar-dark", 4.5],
      ["facet-priority-p2-dark", "facet-sidebar-dark", 4.5],
      ["facet-priority-p3-dark", "facet-sidebar-dark", 4.5],
      ["facet-priority-p4-dark", "facet-sidebar-dark", 4.5],
      ["facet-due-overdue-dark", "facet-canvas-dark", 4.5],
      ["facet-due-today-dark", "facet-canvas-dark", 4.5],
      ["facet-due-tomorrow-dark", "facet-canvas-dark", 4.5],
      ["facet-due-this-week-dark", "facet-canvas-dark", 4.5],
      ["facet-due-later-dark", "facet-canvas-dark", 4.5],
      ["undo-text", "undo-surface", 4.5],
      ["undo-accent", "undo-surface", 4.5],
      ["facet-text-dark", "facet-elevated-dark", 4.5],
      ["facet-brand-dark", "facet-elevated-dark", 4.5],
      ["facet-text-light", "color-board-card", 4.5],
      ["facet-text-secondary-light", "color-board-card", 4.5],
      ["facet-text-dark", "facet-sidebar-dark", 4.5],
    ] as const;
    for (const [foreground, background, minimum] of pairs) {
      expect(
        contrast(
          resolveColor(tokens, foreground),
          resolveColor(tokens, background),
        ),
        `${foreground} on ${background}`,
      ).toBeGreaterThanOrEqual(minimum);
    }
  });
});
