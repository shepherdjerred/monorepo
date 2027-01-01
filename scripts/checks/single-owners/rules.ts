/**
 * The concepts that have one owner across the repository. An import boundary
 * cannot express these: each is a call, a function shape or a constructor.
 */

import { CONSOLES } from "../console-stack-rules.ts";
import {
  canonicalSerialisers,
  constantTimeComparisons,
  type Detector,
  detectHtmlEscapers,
  honoConstructions,
  legacyErrorsDsnReads,
  slugifiers,
  textTruncators,
} from "./detect.ts";

export type SingleOwnerRule = Readonly<{
  /** Kebab-case and unique; the `rule` of an entry in the list. */
  id: string;
  /** Why the concept has one owner. Printed with every violation. */
  description: string;
  /** What to do instead of adding a copy. */
  fix: string;
  /** Whether the rule applies to a repository-relative path. */
  inScope: (path: string) => boolean;
  /** Path prefixes where the concept lives and may be used freely. */
  ownedBy: readonly string[];
  /** A file whose text does not match cannot hold an occurrence. */
  hint: RegExp;
  detect: Detector;
}>;

const CONSOLE_SOURCES = CONSOLES.filter(
  ({ kind }) => kind === "typescript",
).map(({ directory }) => `${directory}/src/`);

export const RULES: readonly SingleOwnerRule[] = [
  {
    id: "canonical-json",
    description:
      "JSON with ordered keys feeds hashes and signatures, so two copies that order keys differently disagree about the same value.",
    fix: "Use canonicalJson from @shepherdjerred/ops-model/encoding/canonical-json.ts (or a package-local code-unit serialiser when @shepherdjerred/ops-model is not a dependency)",
    inScope: () => true,
    ownedBy: ["packages/ops-model/src/encoding/canonical-json.ts"],
    hint: /\.(?:sort|toSorted)\s*\(/u,
    detect: canonicalSerialisers,
  },
  {
    id: "console-raw-hono",
    description:
      "Consoles get identity, CSRF, metrics and error handling from one server factory; an app built by hand has only what it remembered to add.",
    fix: "Build the app with createConsoleServer from @shepherdjerred/console-server",
    inScope: (path) =>
      CONSOLE_SOURCES.some((directory) => path.startsWith(directory)),
    ownedBy: [],
    hint: /Hono/u,
    detect: honoConstructions,
  },
  {
    id: "constant-time-compare",
    description:
      "Secrets are compared in one place, so the comparison is reviewed once.",
    fix: "Use constantTimeEqual or machineToken from @shepherdjerred/console-server",
    inScope: () => true,
    ownedBy: ["packages/console-server/src/"],
    hint: /timingSafeEqual|\s\^\s/u,
    detect: constantTimeComparisons,
  },
  {
    id: "legacy-errors-dsn",
    description:
      "A service that reads only the old DSN name stops reporting errors, without failing, once its chart emits only ERRORS_DSN.",
    fix: "Use resolveErrorsDsn or resolveTemporalErrorsDsn from @shepherdjerred/errors-config/server, or consoleErrorReportingFromEnv in a console",
    // Homelab charts emit the variable; they do not read it.
    inScope: (path) => !path.startsWith("packages/homelab/"),
    ownedBy: ["packages/errors-config/src/"],
    hint: /BUGSINK_DSN/u,
    detect: legacyErrorsDsnReads,
  },
  {
    id: "html-escape",
    description:
      "HTML escaping belongs in one place so every site and template escapes the same metacharacters consistently.",
    fix: "Use escapeHtml from @shepherdjerred/text",
    inScope: () => true,
    ownedBy: ["packages/text/src/"],
    hint: /&amp;|escapeHtml|htmlEscape/iu,
    detect: detectHtmlEscapers,
  },
  {
    id: "slugify",
    description:
      "Slug generation belongs in one place so diacritics, punctuation collapsing, and length bounds behave consistently.",
    fix: "Use slugify from @shepherdjerred/text",
    inScope: () => true,
    ownedBy: ["packages/text/src/"],
    hint: /slugify|toSlug/iu,
    detect: slugifiers,
  },
  {
    id: "text-truncate",
    description:
      "Text truncation belongs in one place so cuts land on grapheme cluster boundaries and never split surrogate pairs or emoji.",
    fix: "Use truncate, truncateGraphemes, or graphemePrefix from @shepherdjerred/text",
    inScope: () => true,
    ownedBy: ["packages/text/src/"],
    hint: /\btruncate/u,
    detect: textTruncators,
  },
];
