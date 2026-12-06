import type { ViewerRole } from "./contract.ts";

export type SpaPathMatch =
  | { readonly kind: "overview" }
  | { readonly kind: "activity" }
  | { readonly kind: "players" }
  | { readonly kind: "player"; readonly id: string }
  | { readonly kind: "pvp" }
  | { readonly kind: "gameplay" }
  | { readonly kind: "staff-network" }
  | { readonly kind: "staff-bounces" }
  | { readonly kind: "staff-query" }
  | { readonly kind: "not-found"; readonly pathname: string };

function decodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

export function matchSpaPath(pathname: string): SpaPathMatch {
  const parts = pathname.split("/").filter((part) => part.length > 0);
  const first = parts[0];
  if (first === undefined) {
    return { kind: "overview" };
  }
  if (parts.length === 1) {
    switch (first) {
      case "activity":
        return { kind: "activity" };
      case "players":
        return { kind: "players" };
      case "pvp":
        return { kind: "pvp" };
      case "gameplay":
        return { kind: "gameplay" };
      default:
        return { kind: "not-found", pathname };
    }
  }
  const second = parts[1];
  if (first === "player" && second !== undefined && parts.length === 2) {
    const decoded = decodeSegment(second).trim();
    if (decoded.length > 0) {
      return { kind: "player", id: decoded };
    }
  }
  if (first === "staff" && second !== undefined && parts.length === 2) {
    switch (second) {
      case "network":
        return { kind: "staff-network" };
      case "bounces":
        return { kind: "staff-bounces" };
      case "query":
        return { kind: "staff-query" };
      default:
        return { kind: "not-found", pathname };
    }
  }
  return { kind: "not-found", pathname };
}

export function isValidSpaRoute(pathname: string, viewer: ViewerRole): boolean {
  const matched = matchSpaPath(pathname);
  if (matched.kind === "not-found") {
    return false;
  }
  if (
    viewer === "public" &&
    (matched.kind === "staff-network" ||
      matched.kind === "staff-bounces" ||
      matched.kind === "staff-query")
  ) {
    return false;
  }
  return true;
}
