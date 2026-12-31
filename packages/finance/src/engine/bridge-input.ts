/** What a month is explained from: its accounts and their transactions. */

import type { FlowType } from "./flows.ts";
import type { Cents } from "./money.ts";

export type BridgeGroup =
  | "cash"
  | "card"
  | "loan"
  | "investment"
  | "property"
  | "other";

export type BridgeAccount = {
  readonly id: string;
  readonly name: string;
  readonly group: BridgeGroup;
  /** Signed. Null when the account did not count at that end of the month. */
  readonly startCents: Cents | null;
  readonly endCents: Cents | null;
};

export type BridgeRow = {
  readonly id: string;
  readonly accountId: string;
  readonly date: string; // YYYY-MM-DD
  readonly amountCents: Cents;
  readonly flow: FlowType;
  /** Money crossing between accounts, as opposed to a trade inside one. */
  readonly isMove: boolean;
};
