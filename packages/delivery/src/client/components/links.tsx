import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { ButtonLink } from "@shepherdjerred/console-ui";
import type { Link as ToolLink } from "@shepherdjerred/ops-model/snapshot.ts";
import type { AppTarget } from "#shared/hub/hub-contract.ts";

/**
 * Plain links to the tools behind a step; the browser decides how to open.
 * In a header bar's actions they take the button look (`look="button"`).
 */
export function ToolLinks({
  links,
  look = "link",
}: {
  links: ToolLink[];
  look?: "link" | "button";
}) {
  if (links.length === 0) return null;
  return (
    <ul className="tool-links">
      {links.map((link) => (
        <li key={link.url}>
          {look === "button" ? (
            <ButtonLink href={link.url} className={`tool-${link.kind}`}>
              {link.label}
              <span aria-hidden="true">↗</span>
            </ButtonLink>
          ) : (
            <a href={link.url} className={`tool-link tool-${link.kind}`}>
              {link.label}
              <span aria-hidden="true"> ↗</span>
            </a>
          )}
        </li>
      ))}
    </ul>
  );
}

/** A link to the app's page for a target; `label` names it when its text alone would not. */
export function TargetLink({
  target,
  label,
  children,
}: {
  target: AppTarget;
  label?: string;
  children: ReactNode;
}) {
  switch (target.kind) {
    case "build": {
      return (
        <Link to="/builds/$" params={{ _splat: target.id }} aria-label={label}>
          {children}
        </Link>
      );
    }
    case "deployment": {
      return (
        <Link
          to="/deployments/$deploymentId"
          params={{ deploymentId: target.id }}
          aria-label={label}
        >
          {children}
        </Link>
      );
    }
    case "environment": {
      return (
        <Link
          to="/environments/$"
          params={{ _splat: target.id }}
          aria-label={label}
        >
          {children}
        </Link>
      );
    }
    case "versionSet": {
      return (
        <Link
          to="/versions/$versionSetId"
          params={{ versionSetId: target.id }}
          aria-label={label}
        >
          {children}
        </Link>
      );
    }
  }
}

export function ShortSha({ sha }: { sha: string }) {
  return (
    <abbr className="mono" title={sha}>
      {sha.slice(0, 7)}
    </abbr>
  );
}
