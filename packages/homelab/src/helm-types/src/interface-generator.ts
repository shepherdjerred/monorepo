import type { TypeScriptInterface } from "./types.js";
import {
  ArraySchema,
  RecordSchema,
  StringSchema,
  ActualNumberSchema,
  ActualBooleanSchema,
} from "./schemas.js";

/**
 * Generate TypeScript code from interface definition
 */
export function generateTypeScriptCode(
  mainInterface: TypeScriptInterface,
  chartName: string,
): string {
  const interfaces: TypeScriptInterface[] = [];

  // Collect all nested interfaces
  collectNestedInterfaces(mainInterface, interfaces);

  let code = `// Generated TypeScript types for ${chartName} Helm chart\n\n`;

  // Generate all interfaces
  for (const iface of interfaces) {
    code += generateInterfaceCode(iface);
    code += "\n";
  }

  // Generate parameter type (flattened dot notation)
  code += generateParameterType(mainInterface, chartName);

  // Add header comment for generated files
  if (code.includes(": any")) {
    code = `// Generated TypeScript types for ${chartName} Helm chart

${code.slice(Math.max(0, code.indexOf("\n\n") + 2))}`;
  }

  return code;
}

function collectNestedInterfaces(
  iface: TypeScriptInterface,
  collected: TypeScriptInterface[],
): void {
  for (const prop of Object.values(iface.properties)) {
    if (prop.nested) {
      collected.push(prop.nested);
      collectNestedInterfaces(prop.nested, collected);
    }
  }

  // Add main interface last so dependencies come first
  if (!collected.some((i) => i.name === iface.name)) {
    collected.push(iface);
  }
}

function formatPropertyJsDoc(
  prop: TypeScriptInterface["properties"][string],
): string {
  const hasDescription = prop.description != null && prop.description !== "";
  if (!hasDescription && prop.default === undefined) {
    return "";
  }

  let doc = `  /**\n`;
  if (hasDescription && prop.description != null) {
    // Format multi-line descriptions properly with " * " prefix
    // Escape */ sequences to prevent premature comment closure
    const escapedDescription = prop.description.replaceAll(
      "*/",
      String.raw`*\/`,
    );
    for (const line of escapedDescription.split("\n")) {
      doc += `   * ${line}\n`;
    }
  }

  if (prop.default !== undefined) {
    const defaultStr = formatDefaultValue(prop.default);
    if (defaultStr !== "" && defaultStr != null) {
      if (hasDescription) {
        doc += `   *\n`;
      }
      doc += `   * @default ${defaultStr}\n`;
    }
  }

  doc += `   */\n`;
  return doc;
}

function generateInterfaceCode(iface: TypeScriptInterface): string {
  const hasProperties = Object.keys(iface.properties).length > 0;

  if (!hasProperties && iface.allowArbitraryProps !== true) {
    // Use 'object' for empty interfaces instead of '{}'
    return `export type ${iface.name} = object;\n`;
  }

  let code = `export type ${iface.name} = {\n`;

  // Add index signature if this type allows arbitrary properties
  if (iface.allowArbitraryProps === true) {
    code += `  /**\n`;
    code += `   * This type allows arbitrary additional properties beyond those defined below.\n`;
    code += `   * This is common for config maps, custom settings, and extensible configurations.\n`;
    code += `   */\n`;
    code += `  [key: string]: unknown;\n`;
  }

  for (const [key, prop] of Object.entries(iface.properties)) {
    const optional = prop.optional ? "?" : "";
    code += formatPropertyJsDoc(prop);
    code += `  ${key}${optional}: ${prop.type};\n`;
  }

  code += "};\n";
  return code;
}

function formatArrayDefault(items: unknown[]): string {
  if (items.length === 0) {
    return "[]";
  }
  if (items.length <= 3) {
    try {
      return JSON.stringify(items);
    } catch {
      return "[...]";
    }
  }
  return `[...] (${String(items.length)} items)`;
}

function formatRecordDefault(record: Record<string, unknown>): string {
  const keys = Object.keys(record);
  if (keys.length === 0) {
    return "{}";
  }
  if (keys.length <= 3) {
    try {
      return JSON.stringify(record);
    } catch {
      return "{...}";
    }
  }
  return `{...} (${String(keys.length)} keys)`;
}

/**
 * Format a default value for display in JSDoc
 */
function formatDefaultValue(value: unknown): string | null {
  if (value === null) {
    return "null";
  }
  if (value === undefined) {
    return null;
  }

  const arrayCheck = ArraySchema.safeParse(value);
  if (arrayCheck.success) {
    return formatArrayDefault(arrayCheck.data);
  }

  const recordCheck = RecordSchema.safeParse(value);
  if (recordCheck.success) {
    return formatRecordDefault(recordCheck.data);
  }

  const stringCheck = StringSchema.safeParse(value);
  if (stringCheck.success) {
    return stringCheck.data.length > 50
      ? `"${stringCheck.data.slice(0, 47)}..."`
      : `"${stringCheck.data}"`;
  }

  const numberCheck = ActualNumberSchema.safeParse(value);
  if (numberCheck.success) {
    return String(numberCheck.data);
  }

  const booleanCheck = ActualBooleanSchema.safeParse(value);
  if (booleanCheck.success) {
    return String(booleanCheck.data);
  }

  try {
    return JSON.stringify(value);
  } catch {
    return "unknown";
  }
}

function generateParameterType(
  iface: TypeScriptInterface,
  chartName: string,
): string {
  const parameterKeys = flattenInterfaceKeys(iface);

  const normalizedChartName = capitalizeFirst(chartName).replaceAll("-", "");
  let code = `export type ${normalizedChartName}HelmParameters = {\n`;

  for (const key of parameterKeys) {
    code += `  "${key}"?: string;\n`;
  }

  code += "};\n";

  return code;
}

function flattenInterfaceKeys(
  iface: TypeScriptInterface,
  prefix = "",
): string[] {
  const keys: string[] = [];

  for (const [key, prop] of Object.entries(iface.properties)) {
    // Remove quotes from key for parameter names
    const cleanKey = key.replaceAll('"', "");
    const fullKey = prefix ? `${prefix}.${cleanKey}` : cleanKey;

    if (prop.nested) {
      keys.push(...flattenInterfaceKeys(prop.nested, fullKey));
    } else {
      keys.push(fullKey);
    }
  }

  return keys;
}

function capitalizeFirst(str: string): string {
  return str.charAt(0).toUpperCase() + str.slice(1);
}
