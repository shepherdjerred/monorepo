/**
 * RFC 4180 CSV parser and Monarch account-type inference helpers.
 */

export type InferredAccountType =
  | "checking"
  | "savings"
  | "credit_card"
  | "loan"
  | "investment"
  | "retirement"
  | "real_estate"
  | "vehicle"
  | "cash"
  | "other";

type CsvState = {
  readonly rows: string[][];
  currentRow: string[];
  currentField: string;
  inQuotes: boolean;
};

function pushCsvRow(state: CsvState): void {
  state.currentRow.push(state.currentField);
  state.rows.push(state.currentRow);
  state.currentRow = [];
  state.currentField = "";
}

function handleQuotedChar(
  state: CsvState,
  text: string,
  index: number,
  ch: string,
): number {
  if (ch !== '"') {
    state.currentField += ch;
    return index;
  }
  if (text[index + 1] === '"') {
    state.currentField += '"';
    return index + 1;
  }
  state.inQuotes = false;
  return index;
}

function handleUnquotedChar(
  state: CsvState,
  text: string,
  index: number,
  ch: string,
): number {
  switch (ch) {
    case '"':
      state.inQuotes = true;
      return index;
    case ",":
      state.currentRow.push(state.currentField);
      state.currentField = "";
      return index;
    case "\r":
      pushCsvRow(state);
      return text[index + 1] === "\n" ? index + 1 : index;
    case "\n":
      pushCsvRow(state);
      return index;
    default:
      state.currentField += ch;
      return index;
  }
}

/**
 * RFC 4180 compliant CSV parser supporting quoted fields, embedded commas,
 * escaped double quotes (`""`), embedded newlines, UTF-8 BOM, and CRLF/LF.
 */
export function parseCsvRows(csvText: string): string[][] {
  const text = csvText.startsWith("\u{FEFF}") ? csvText.slice(1) : csvText;
  const state: CsvState = {
    rows: [],
    currentRow: [],
    currentField: "",
    inQuotes: false,
  };

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === undefined) {
      break;
    }
    i = state.inQuotes
      ? handleQuotedChar(state, text, i, ch)
      : handleUnquotedChar(state, text, i, ch);
  }

  if (state.inQuotes) {
    throw new RangeError("Unterminated quoted field in CSV input");
  }

  if (state.currentField.length > 0 || state.currentRow.length > 0) {
    pushCsvRow(state);
  }

  return state.rows.filter(
    (row) => !(row.length === 1 && (row[0] ?? "").trim().length === 0),
  );
}

type AccountTypeRule = {
  readonly keywords: readonly string[];
  readonly type: InferredAccountType;
  readonly isAsset: boolean;
};

const ACCOUNT_TYPE_RULES: readonly AccountTypeRule[] = [
  {
    keywords: ["401k", "401(k)", "ira", "roth", "retirement"],
    type: "retirement",
    isAsset: true,
  },
  {
    keywords: [
      "brokerage",
      "investment",
      "fidelity",
      "schwab",
      "vanguard",
      "hsa",
      "espp",
      "rsu",
    ],
    type: "investment",
    isAsset: true,
  },
  {
    keywords: ["loan", "mortgage", "edfinancial", "student", "auto finance"],
    type: "loan",
    isAsset: false,
  },
  {
    keywords: [
      "credit",
      "card",
      "sapphire",
      "amex",
      "freedom",
      "venture",
      "visa",
      "mastercard",
      "discover",
      "bilt",
    ],
    type: "credit_card",
    isAsset: false,
  },
  { keywords: ["savings", "hysa"], type: "savings", isAsset: true },
  { keywords: ["checking", "debit"], type: "checking", isAsset: true },
  { keywords: ["audi", "car", "vehicle"], type: "vehicle", isAsset: true },
  {
    keywords: ["house", "home", "property"],
    type: "real_estate",
    isAsset: true,
  },
  { keywords: ["cash", "venmo", "wallet"], type: "cash", isAsset: true },
];

export function inferAccountTypeFromName(name: string): {
  readonly type: InferredAccountType;
  readonly isAsset: boolean;
} {
  const lower = name.toLowerCase();
  for (const rule of ACCOUNT_TYPE_RULES) {
    if (rule.keywords.some((keyword) => lower.includes(keyword))) {
      return { type: rule.type, isAsset: rule.isAsset };
    }
  }
  return { type: "other", isAsset: true };
}
