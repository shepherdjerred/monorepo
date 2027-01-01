/** Dates are ledger days (YYYY-MM-DD), amounts are integer cents. */
export type Cadence =
  | "month"
  | "quarter"
  | "half"
  | "year"
  | "anniversary"
  | "once"
  | "fourYears";
export type Perk = {
  id: string;
  name: string;
  terms: string;
  cadence: Cadence;
  cap: number | null;
  decemberCap?: number;
  enrollment?: boolean;
  waitDays?: number;
  from?: string;
  until?: string;
  url?: string;
  purchase?: RegExp;
  credit?: RegExp;
  kind?: "reward" | "manual" | "threshold" | "match" | "credit";
  threshold?: number;
};
export type Product = {
  id: string;
  name: string;
  url: string;
  checked: string;
  price: number | null;
  billing: "month" | "year";
  fee?: RegExp;
  shared?: boolean;
  perks: Perk[];
};
export type Entry = {
  id: string;
  date: string;
  merchant: string;
  statement: string;
  receipt: string;
  amount: number;
  accountId: string;
};
export type BenefitAccount = {
  id: string;
  name: string;
  institution: string;
  type: string;
  stale: boolean;
  closed: boolean;
};
export type Setting = {
  productId?: string | undefined;
  since?: string | undefined;
  anniversary?: string | undefined;
  waived?: boolean | undefined;
  airline?: string | undefined;
  enrollments?: Record<string, string> | undefined;
  /** Current setup, even when the original enrollment date is unknown. */
  confirmed?: string[] | undefined;
  dismissed?: string[] | undefined;
  custom?:
    | Pick<Perk, "name" | "terms" | "cap" | "cadence" | "id">[]
    | undefined;
};
export type Decision = {
  id: string;
  perkId: string;
  action: "confirm" | "reject" | "link" | "use";
  transactionId?: string | undefined;
  creditId?: string | undefined;
  date?: string | undefined;
  amount?: number | undefined;
};
export type Evidence = {
  id: string;
  date: string;
  label: string;
  amount: number;
  reason: string;
  role: "purchase" | "credit" | "fee" | "use" | "reversal" | "reward";
  linkedId?: string;
  decisionId?: string;
  status?: PerkSummary["status"];
  expected?: number;
};
export type BenefitPeriod = {
  start: string;
  end: string;
  cap: number | null;
  received: number;
  used: number;
  pending: number;
  remaining: number | null;
  status:
    | "Available"
    | "Likely used"
    | "Awaiting credit"
    | "Partial"
    | "Reimbursed"
    | "Investigate"
    | "Expired"
    | "Needs verification"
    | "Used";
};
export type PerkSummary = Omit<Perk, "purchase" | "credit"> &
  BenefitPeriod & {
    periods: BenefitPeriod[];
    evidence: Evidence[];
  };
export type AccountBenefits = {
  account: BenefitAccount;
  productId: string | null;
  name: string;
  url: string | null;
  price: number | null;
  billing: "month" | "year";
  anniversary: string | null;
  renewal: string | null;
  fees: number;
  credits: number;
  rewards: number;
  interest: number;
  start: string;
  end: string;
  incomplete: boolean;
  settings: Setting;
  decisions: Decision[];
  charges: Evidence[];
  lastFee?: Evidence;
  previousFee?: number;
  perks: PerkSummary[];
};
export type Overview = {
  today: string;
  year: number;
  firstYear: number;
  products: { id: string; name: string }[];
  accounts: AccountBenefits[];
};
