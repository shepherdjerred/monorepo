import {
  parseWorkbookRange,
  type Workbook,
  type WorkbookCellValue,
} from "./workbook.ts";

type Expr =
  | { kind: "value"; value: WorkbookCellValue }
  | { kind: "address"; address: string; sheet?: string }
  | { kind: "binary"; op: string; left: Expr; right: Expr }
  | { kind: "call"; name: string; args: Expr[] };

const TOKEN =
  /\s*(?:"(?:[^"]|"")*"|'(?:[^']|'')*'!|[a-z_]\w*!|\$?[a-z]{1,3}\$?[1-9]\d*(?::\$?[a-z]{1,3}\$?[1-9]\d*)?(?![\w.(])|\d+(?:\.\d*)?(?:e[+-]?\d+)?|\.\d+(?:e[+-]?\d+)?|[a-z_]\w*|<=|>=|<>|[+*/^<>=(),-])/iuy;
const PRECEDENCE = new Map([
  ["=", 1],
  ["<>", 1],
  ["<", 1],
  [">", 1],
  ["<=", 1],
  [">=", 1],
  ["+", 2],
  ["-", 2],
  ["*", 3],
  ["/", 3],
  ["^", 4],
]);
class FormulaError extends Error {}
function failure(code = "#VALUE!"): never {
  throw new FormulaError(code);
}

function tokensOf(source: string): string[] {
  if (source.length > 2048) failure();
  const tokens: string[] = [];
  TOKEN.lastIndex = 0;
  while (TOKEN.lastIndex < source.length) {
    const token = TOKEN.exec(source)?.[0].trim();
    if (token === undefined || token === "" || tokens.length >= 256)
      failure("#PARSE!");
    tokens.push(token);
  }
  return tokens;
}

function parseFormula(source: string): Expr {
  const tokens = tokensOf(source.trim());
  let cursor = 0;
  const take = () => tokens[cursor++] ?? "";
  function requireToken(expected: string): void {
    if (take() !== expected) failure("#PARSE!");
  }
  function parseCall(name: string): Expr {
    take();
    const args: Expr[] = [];
    if (tokens[cursor] !== ")") {
      args.push(expression(1));
      while (tokens[cursor] === ",") {
        take();
        args.push(expression(1));
      }
    }
    requireToken(")");
    return { kind: "call", name: name.toUpperCase(), args };
  }
  function primary(): Expr {
    const token = take();
    if (token === "(") {
      const value = expression(1);
      requireToken(")");
      return value;
    }
    if (token === "+" || token === "-") {
      return {
        kind: "binary",
        op: token === "-" ? "*" : "+",
        left: { kind: "value", value: token === "-" ? -1 : 0 },
        right: expression(4),
      };
    }
    if (token.startsWith('"'))
      return { kind: "value", value: token.slice(1, -1).replaceAll('""', '"') };
    if (/^\d|^\.\d/u.test(token))
      return { kind: "value", value: Number(token) };
    if (token.endsWith("!")) {
      const name = token.slice(0, -1);
      const sheet = name.startsWith("'")
        ? name.slice(1, -1).replaceAll("''", "'")
        : name;
      return { kind: "address", sheet, address: take().replaceAll("$", "") };
    }
    if (parseWorkbookRange(token.replaceAll("$", "")) !== null)
      return { kind: "address", address: token.replaceAll("$", "") };
    if (tokens[cursor] === "(") return parseCall(token);
    if (/^(?:TRUE|FALSE)$/iu.test(token))
      return { kind: "value", value: token.toUpperCase() === "TRUE" };
    return failure("#NAME?");
  }
  function expression(minimum: number): Expr {
    let left = primary();
    for (;;) {
      const op = tokens[cursor] ?? "";
      const precedence = PRECEDENCE.get(op) ?? 0;
      if (precedence < minimum) return left;
      take();
      const right = expression(precedence + (op === "^" ? 0 : 1));
      left = { kind: "binary", op, left, right };
    }
  }
  const parsed = expression(1);
  if (cursor !== tokens.length) failure("#PARSE!");
  return parsed;
}

const SUPPORTED_FUNCTIONS = new Set([
  "IF",
  "SUM",
  "AVERAGE",
  "COUNT",
  "MIN",
  "MAX",
]);
function supported(expr: Expr): boolean {
  switch (expr.kind) {
    case "binary":
      return supported(expr.left) && supported(expr.right);
    case "call":
      return (
        SUPPORTED_FUNCTIONS.has(expr.name) &&
        expr.args.every((arg) => supported(arg))
      );
    case "address":
    case "value":
      return true;
  }
}
export function supportedWorkbookFormula(formula: string): boolean {
  try {
    return supported(parseFormula(formula));
  } catch (error) {
    if (error instanceof FormulaError) return false;
    throw error;
  }
}
export function renameWorkbookFormulaSheet(
  input: string,
  previous: string,
  next: string,
): string {
  return input.replaceAll(
    /"(?:[^"]|"")*"|(?:'(?:[^']|'')*'|[a-z_]\w*)!/giu,
    (token) => {
      if (token.startsWith('"')) return token;
      const name = token.slice(0, -1);
      const decoded = name.startsWith("'")
        ? name.slice(1, -1).replaceAll("''", "'")
        : name;
      return decoded.toUpperCase() === previous.toUpperCase()
        ? `'${next.replaceAll("'", "''")}'!`
        : token;
    },
  );
}
type Value = WorkbookCellValue | WorkbookCellValue[];
function scalar(value: Value): WorkbookCellValue {
  return Array.isArray(value) ? failure() : value;
}
function numeric(value: Value): number {
  const result = Number(scalar(value));
  return Number.isFinite(result) ? result : failure();
}
function binary(op: string, a: Value, b: Value): WorkbookCellValue {
  switch (op) {
    case "=":
      return scalar(a) === scalar(b);
    case "<>":
      return scalar(a) !== scalar(b);
    case ">":
      return numeric(a) > numeric(b);
    case "<":
      return numeric(a) < numeric(b);
    case "<=":
      return numeric(a) <= numeric(b);
    case ">=":
      return numeric(a) >= numeric(b);
    case "+":
      return numeric(a) + numeric(b);
    case "-":
      return numeric(a) - numeric(b);
    case "*":
      return numeric(a) * numeric(b);
    case "/":
      return numeric(b) === 0 ? failure("#DIV/0!") : numeric(a) / numeric(b);
    default:
      return numeric(a) ** numeric(b);
  }
}

function isTruthy(value: WorkbookCellValue): boolean {
  return value !== null && value !== false && value !== 0 && value !== "";
}
function aggregate(name: string, values: number[]): WorkbookCellValue {
  const sum = values.reduce((total, value) => total + value, 0);
  switch (name) {
    case "SUM":
      return sum;
    case "COUNT":
      return values.length;
    case "AVERAGE":
      return values.length === 0 ? failure("#DIV/0!") : sum / values.length;
    case "MIN":
      return values.length === 0
        ? 0
        : values.reduce((left, right) => Math.min(left, right));
    case "MAX":
      return values.length === 0
        ? 0
        : values.reduce((left, right) => Math.max(left, right));
    default:
      return failure("#NAME?");
  }
}

export function calculateWorkbook(workbook: Workbook): Workbook {
  const sheets = new Map(
    workbook.sheets.map((sheet) => [
      sheet.name.toUpperCase(),
      new Map(
        sheet.cells.map((cell) => [
          `${String(cell.row)}:${String(cell.column)}`,
          cell.input,
        ]),
      ),
    ]),
  );
  const calculated = new Map<string, WorkbookCellValue | FormulaError>();
  const active = new Set<string>();
  let remaining = 1_000_000;
  function readCell(
    sheet: string,
    row: number,
    column: number,
  ): WorkbookCellValue {
    if (--remaining < 0) failure("#LIMIT!");
    const coordinates = `${String(row)}:${String(column)}`;
    const key = `${sheet}!:${coordinates}`;
    const existing = calculated.get(key);
    if (existing instanceof FormulaError) throw existing;
    if (existing !== undefined) return existing;
    const cells = sheets.get(sheet);
    if (cells === undefined) return failure("#REF!");
    const input = cells.get(coordinates) ?? null;
    if (typeof input !== "string") return input;
    if (input.startsWith("'")) return input.slice(1);
    if (!input.startsWith("=")) return input;
    if (active.has(key)) return failure("#CYCLE!");
    if (active.size >= 128) return failure("#LIMIT!");
    active.add(key);
    try {
      const value = scalar(evaluate(parseFormula(input.slice(1)), sheet));
      if (typeof value === "number" && !Number.isFinite(value))
        failure("#NUM!");
      calculated.set(key, value);
      return value;
    } catch (error) {
      if (error instanceof FormulaError) calculated.set(key, error);
      throw error;
    } finally {
      active.delete(key);
    }
  }

  function evaluateCall(
    expr: Extract<Expr, { kind: "call" }>,
    sheet: string,
  ): Value {
    if (expr.name === "IF") {
      const [condition, yes, no] = expr.args;
      if (
        condition === undefined ||
        yes === undefined ||
        no === undefined ||
        expr.args.length !== 3
      )
        return failure();
      return evaluate(
        isTruthy(scalar(evaluate(condition, sheet))) ? yes : no,
        sheet,
      );
    }
    const values = expr.args
      .flatMap((arg) => evaluate(arg, sheet))
      .flatMap((value) => (typeof value === "number" ? [value] : []));
    return aggregate(expr.name, values);
  }

  function evaluate(expr: Expr, sheet: string): Value {
    switch (expr.kind) {
      case "value":
        return expr.value;
      case "binary":
        return binary(
          expr.op,
          evaluate(expr.left, sheet),
          evaluate(expr.right, sheet),
        );
      case "address": {
        const range = parseWorkbookRange(expr.address);
        if (range === null) return failure("#REF!");
        const target = expr.sheet?.toUpperCase() ?? sheet;
        if (!expr.address.includes(":"))
          return readCell(target, range.startRow, range.startColumn);
        const values: WorkbookCellValue[] = [];
        for (let row = range.startRow; row <= range.endRow; row++)
          for (
            let column = range.startColumn;
            column <= range.endColumn;
            column++
          )
            values.push(readCell(target, row, column));
        return values;
      }
      case "call": {
        return evaluateCall(expr, sheet);
      }
    }
  }
  return {
    sheets: workbook.sheets.map((sheet) => ({
      ...sheet,
      cells: sheet.cells.map((cell) => {
        try {
          return {
            ...cell,
            value: readCell(sheet.name.toUpperCase(), cell.row, cell.column),
          };
        } catch (error) {
          if (!(error instanceof FormulaError)) throw error;
          return { ...cell, value: error.message };
        }
      }),
    })),
  };
}
