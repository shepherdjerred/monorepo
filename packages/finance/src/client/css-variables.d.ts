import "react";

declare module "react" {
  // React types only the CSS properties it knows, and only an interface can
  // merge with that list. These are the ones the page sets for its styles.
  interface CSSProperties {
    /** Fractions of the bridge's scale. */
    "--at"?: number;
    "--from"?: number;
    "--low"?: number;
    "--size"?: number | string;
    "--bar"?: string;
    "--steps"?: number;
    /** How far along a chart its label sits, from 0 to 1. */
    "--x"?: number;
  }
}
