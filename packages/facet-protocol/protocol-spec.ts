import {
  extractDeclarations,
  type RawDeclaration,
  requireGroup,
  splitTopLevel,
  stripRustComments,
} from "./rust-syntax.ts";

export type ProtocolUnitEnum = {
  readonly name: string;
  readonly variants: readonly string[];
};

export type ProtocolTaggedVariant = {
  readonly name: string;
  readonly payloadType: string;
};

export type ProtocolTaggedEnum = {
  readonly name: string;
  readonly tagKey: string;
  readonly contentKey: string;
  readonly variants: readonly ProtocolTaggedVariant[];
};

export type ProtocolField = {
  readonly rustName: string;
  readonly pascalName: string;
  readonly rustType: string;
  readonly csharpType: string;
  readonly optional: boolean;
};

export type ProtocolStruct = {
  readonly name: string;
  readonly fields: readonly ProtocolField[];
};

export type ProtocolSpec = {
  readonly unitEnums: readonly ProtocolUnitEnum[];
  readonly taggedEnums: readonly ProtocolTaggedEnum[];
  readonly structs: readonly ProtocolStruct[];
};

function inspectAttributes(
  itemName: string,
  attributes: readonly string[],
): {
  readonly hasTypeshare: boolean;
  readonly serdeAttributes: readonly string[];
} {
  let hasTypeshare = false;
  const serdeAttributes: string[] = [];

  for (const attr of attributes) {
    if (attr === "typeshare") {
      hasTypeshare = true;
      continue;
    }
    if (attr.startsWith("derive(") && attr.endsWith(")")) {
      continue;
    }
    if (attr.startsWith("serde(") && attr.endsWith(")")) {
      serdeAttributes.push(attr.slice("serde(".length, -1).trim());
      continue;
    }
    throw new Error(`Unhandled Rust attribute #[${attr}] on '${itemName}'.`);
  }

  return { hasTypeshare, serdeAttributes };
}

function parseTaggedSerdeConfig(
  enumName: string,
  serdeAttributes: readonly string[],
): { readonly tagKey: string; readonly contentKey: string } {
  if (serdeAttributes.length !== 1) {
    throw new Error(
      `Tagged enum '${enumName}' must carry exactly #[serde(tag = "type", content = "args")], got: ${JSON.stringify(serdeAttributes)}`,
    );
  }

  const entries = splitTopLevel(serdeAttributes.join(""), ",")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);

  let tagKey: string | undefined;
  let contentKey: string | undefined;

  for (const entry of entries) {
    const kv = /^([a-z_]+)\s*=\s*"([^"]+)"$/u.exec(entry);
    if (kv === null) {
      throw new Error(
        `Unhandled #[serde(${entry})] option on enum '${enumName}'.`,
      );
    }
    const key = requireGroup(kv, 1);
    const val = requireGroup(kv, 2);
    if (key === "tag") {
      tagKey = val;
    } else if (key === "content") {
      contentKey = val;
    } else {
      throw new Error(
        `Unhandled #[serde(${entry})] key '${key}' on enum '${enumName}'.`,
      );
    }
  }

  if (tagKey !== "type" || contentKey !== "args") {
    throw new Error(
      `Unsupported #[serde] representation on '${enumName}': expected tag="type", content="args", got tag=${String(tagKey)}, content=${String(contentKey)}.`,
    );
  }

  return { tagKey, contentKey };
}

function snakeToPascalCase(snake: string): string {
  return snake
    .split("_")
    .filter((segment) => segment.length > 0)
    .map((segment) => segment.charAt(0).toUpperCase() + segment.slice(1))
    .join("");
}

function unwrapGeneric(rawType: string, wrapper: string): string | undefined {
  const prefix = `${wrapper}<`;
  if (!rawType.startsWith(prefix) || !rawType.endsWith(">")) {
    return undefined;
  }
  return rawType.slice(prefix.length, -1).trim();
}

function resolveNonOptionalCSharpType(
  rawType: string,
  knownTypes: ReadonlySet<string>,
  context: string,
): string {
  const trimmed = rawType.trim();

  if (trimmed === "String") return "string";
  if (trimmed === "bool") return "bool";
  if (trimmed === "f64") return "double";
  if (trimmed === "i32") return "int";

  if (unwrapGeneric(trimmed, "Option") !== undefined) {
    throw new Error(
      `Nested or unsupported Option placement '${trimmed}' at ${context}.`,
    );
  }

  const vecInner = unwrapGeneric(trimmed, "Vec");
  if (vecInner !== undefined) {
    const itemType = resolveNonOptionalCSharpType(
      vecInner,
      knownTypes,
      context,
    );
    return `IReadOnlyList<${itemType}>`;
  }

  const mapInner = unwrapGeneric(trimmed, "HashMap");
  if (mapInner !== undefined) {
    const args = splitTopLevel(mapInner, ",").map((part) => part.trim());
    if (args.length !== 2) {
      throw new Error(`Invalid HashMap type '${trimmed}' at ${context}.`);
    }
    if (args[0] !== "String") {
      throw new Error(
        `Unsupported HashMap key type '${String(args[0])}' at ${context}; only String keys are supported.`,
      );
    }
    const valueType = resolveNonOptionalCSharpType(
      args.slice(1).join(""),
      knownTypes,
      context,
    );
    return `IReadOnlyDictionary<string, ${valueType}>`;
  }

  if (knownTypes.has(trimmed)) {
    return trimmed;
  }

  throw new Error(`Unrecognized Rust field type '${trimmed}' at ${context}.`);
}

function resolveFieldCSharpType(
  rawType: string,
  knownTypes: ReadonlySet<string>,
  context: string,
): { readonly csharpType: string; readonly optional: boolean } {
  const trimmed = rawType.trim();
  const optionInner = unwrapGeneric(trimmed, "Option");
  if (optionInner !== undefined) {
    const innerCSharp = resolveNonOptionalCSharpType(
      optionInner,
      knownTypes,
      context,
    );
    return {
      csharpType: `${innerCSharp}?`,
      optional: true,
    };
  }
  return {
    csharpType: resolveNonOptionalCSharpType(trimmed, knownTypes, context),
    optional: false,
  };
}

function splitEntries(body: string): string[] {
  return splitTopLevel(body, ",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

function parseUnitEnum(
  decl: RawDeclaration,
  rawVariants: readonly string[],
  serdeAttributes: readonly string[],
): ProtocolUnitEnum {
  if (serdeAttributes.length > 0) {
    throw new Error(
      `Unhandled #[serde(${serdeAttributes.join(", ")})] on unit enum '${decl.name}'.`,
    );
  }
  const variants = rawVariants.map((entry) => {
    if (!/^[A-Z_a-z]\w*$/u.test(entry)) {
      throw new Error(
        `Unsupported variant '${entry}' in unit enum '${decl.name}'.`,
      );
    }
    return entry;
  });
  return { name: decl.name, variants };
}

function parseTaggedEnum(
  decl: RawDeclaration,
  rawVariants: readonly string[],
  context: {
    readonly serdeAttributes: readonly string[];
    readonly knownTypes: ReadonlySet<string>;
  },
): ProtocolTaggedEnum {
  const { tagKey, contentKey } = parseTaggedSerdeConfig(
    decl.name,
    context.serdeAttributes,
  );
  const variants: ProtocolTaggedVariant[] = rawVariants.map((entry) => {
    const match = /^([A-Z_a-z]\w*)\(\s*([A-Z_a-z]\w*)\s*\)$/u.exec(entry);
    if (match === null) {
      throw new Error(
        `Unsupported tagged enum variant '${entry}' in '${decl.name}'.`,
      );
    }
    const variantName = requireGroup(match, 1);
    const payloadType = requireGroup(match, 2);
    if (!context.knownTypes.has(payloadType)) {
      throw new Error(
        `Unrecognized payload type '${payloadType}' in '${decl.name}::${variantName}'.`,
      );
    }
    return { name: variantName, payloadType };
  });
  return { name: decl.name, tagKey, contentKey, variants };
}

function readEnumVariants(decl: RawDeclaration): string[] {
  const rawVariants = splitEntries(decl.body);
  if (rawVariants.length === 0) {
    throw new Error(`Enum '${decl.name}' has no variants.`);
  }
  for (const entry of rawVariants) {
    if (entry.includes("#[")) {
      throw new Error(
        `Unhandled variant attribute in enum '${decl.name}': '${entry}'.`,
      );
    }
  }
  return rawVariants;
}

function parseStruct(
  decl: RawDeclaration,
  serdeAttributes: readonly string[],
  knownTypes: ReadonlySet<string>,
): ProtocolStruct {
  if (serdeAttributes.length > 0) {
    throw new Error(
      `Unhandled #[serde(${serdeAttributes.join(", ")})] on struct '${decl.name}'.`,
    );
  }

  const rawFields = splitEntries(decl.body);

  const fields: ProtocolField[] = rawFields.map((entry) => {
    if (entry.includes("#[")) {
      throw new Error(
        `Unhandled field attribute in struct '${decl.name}': '${entry}'.`,
      );
    }
    const fieldMatch = /^pub\s+([a-z][a-z0-9_]*)\s*:(.+)$/su.exec(entry);
    if (fieldMatch === null) {
      throw new Error(
        `Invalid field declaration '${entry}' in struct '${decl.name}'.`,
      );
    }
    const rustName = requireGroup(fieldMatch, 1);
    const rustType = requireGroup(fieldMatch, 2).trim();
    const pascalName = snakeToPascalCase(rustName);
    if (pascalName === decl.name) {
      throw new Error(
        `Property '${pascalName}' collides with enclosing record name '${decl.name}'.`,
      );
    }
    const { csharpType, optional } = resolveFieldCSharpType(
      rustType,
      knownTypes,
      `${decl.name}.${rustName}`,
    );
    return {
      rustName,
      pascalName,
      rustType,
      csharpType,
      optional,
    };
  });

  return { name: decl.name, fields };
}

export function parseFacetProtocol(rustSource: string): ProtocolSpec {
  const clean = stripRustComments(rustSource);
  const rawDeclarations = extractDeclarations(clean);

  const typeshareDecls: {
    readonly decl: RawDeclaration;
    readonly serdeAttributes: readonly string[];
  }[] = [];
  const knownTypes = new Set<string>();

  for (const decl of rawDeclarations) {
    const { hasTypeshare, serdeAttributes } = inspectAttributes(
      decl.name,
      decl.attributes,
    );
    if (!hasTypeshare) {
      continue;
    }
    if (knownTypes.has(decl.name)) {
      throw new Error(`Duplicate #[typeshare] type '${decl.name}'.`);
    }
    knownTypes.add(decl.name);
    typeshareDecls.push({ decl, serdeAttributes });
  }

  const unitEnums: ProtocolUnitEnum[] = [];
  const taggedEnums: ProtocolTaggedEnum[] = [];
  const structs: ProtocolStruct[] = [];

  for (const { decl, serdeAttributes } of typeshareDecls) {
    if (decl.kind === "struct") {
      structs.push(parseStruct(decl, serdeAttributes, knownTypes));
      continue;
    }
    const rawVariants = readEnumVariants(decl);
    if (rawVariants[0]?.includes("(") === true) {
      taggedEnums.push(
        parseTaggedEnum(decl, rawVariants, { serdeAttributes, knownTypes }),
      );
    } else {
      unitEnums.push(parseUnitEnum(decl, rawVariants, serdeAttributes));
    }
  }

  return { unitEnums, taggedEnums, structs };
}
