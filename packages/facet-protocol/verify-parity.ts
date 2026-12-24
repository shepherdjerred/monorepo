import { IDENTIFIABLE_ENTITY_STRUCTS } from "./post-process-swift.ts";
import type { ProtocolSpec } from "./protocol-spec.ts";

function extractDelimitedBlock(
  source: string,
  headerIndex: number,
  openChar: string,
  closeChar: string,
): string {
  const openPos = source.indexOf(openChar, headerIndex);
  if (openPos === -1) {
    throw new Error(
      `Missing '${openChar}' after index ${String(headerIndex)}.`,
    );
  }
  let depth = 1;
  let i = openPos + 1;
  while (i < source.length && depth > 0) {
    if (source[i] === openChar) depth += 1;
    else if (source[i] === closeChar) depth -= 1;
    i += 1;
  }
  return source.slice(openPos, i);
}

type GeneratedSources = {
  readonly tsIndex: string;
  readonly swiftContent: string;
  readonly csharpContent: string;
};

function verifyUnitEnum(
  unitEnum: ProtocolSpec["unitEnums"][number],
  { tsIndex, swiftContent, csharpContent }: GeneratedSources,
): void {
  if (!tsIndex.includes(`export enum ${unitEnum.name} {`)) {
    throw new Error(`TS missing enum '${unitEnum.name}'.`);
  }
  if (
    !swiftContent.includes(
      `public enum ${unitEnum.name}: String, Codable, Sendable, Equatable, Hashable {`,
    )
  ) {
    throw new Error(
      `Swift missing enum '${unitEnum.name}' with required conformances.`,
    );
  }
  if (!csharpContent.includes(`public enum ${unitEnum.name}`)) {
    throw new Error(`C# missing enum '${unitEnum.name}'.`);
  }
  for (const variant of unitEnum.variants) {
    if (!tsIndex.includes(`${variant} = "${variant}"`)) {
      throw new Error(
        `TS enum '${unitEnum.name}' missing variant '${variant}'.`,
      );
    }
    if (!swiftContent.includes(`= "${variant}"`)) {
      throw new Error(
        `Swift enum '${unitEnum.name}' missing variant '${variant}'.`,
      );
    }
    if (!csharpContent.includes(`    ${variant},`)) {
      throw new Error(
        `C# enum '${unitEnum.name}' missing variant '${variant}'.`,
      );
    }
  }
}

function verifyStructField(
  structName: string,
  field: ProtocolSpec["structs"][number]["fields"][number],
  blocks: {
    readonly tsBlock: string;
    readonly swiftBlock: string;
    readonly csharpBlock: string;
  },
): void {
  const { tsBlock, swiftBlock, csharpBlock } = blocks;
  const tsFieldToken = field.optional
    ? `  ${field.rustName}?: `
    : `  ${field.rustName}: `;
  if (!tsBlock.includes(tsFieldToken)) {
    throw new Error(
      `TS interface '${structName}' missing field '${field.rustName}'.`,
    );
  }
  if (!swiftBlock.includes(`public let ${field.rustName}: `)) {
    throw new Error(
      `Swift struct '${structName}' missing field '${field.rustName}'.`,
    );
  }
  if (
    !csharpBlock.includes(
      `[property: JsonPropertyName("${field.rustName}")]`,
    ) ||
    !csharpBlock.includes(`${field.csharpType} ${field.pascalName}`)
  ) {
    throw new Error(
      `C# record '${structName}' missing field '${field.rustName}' (${field.csharpType} ${field.pascalName}).`,
    );
  }
}

function verifyStruct(
  structDef: ProtocolSpec["structs"][number],
  { tsIndex, swiftContent, csharpContent }: GeneratedSources,
): void {
  const tsHeader = `export interface ${structDef.name} {`;
  const tsHeaderIdx = tsIndex.indexOf(tsHeader);
  if (tsHeaderIdx === -1) {
    throw new Error(`TS missing interface '${structDef.name}'.`);
  }
  const tsBlock = extractDelimitedBlock(tsIndex, tsHeaderIdx, "{", "}");

  const expectedSwiftConformances = IDENTIFIABLE_ENTITY_STRUCTS.has(
    structDef.name,
  )
    ? "Codable, Sendable, Equatable, Hashable, Identifiable"
    : "Codable, Sendable, Equatable, Hashable";
  const swiftHeader = `public struct ${structDef.name}: ${expectedSwiftConformances} {`;
  const swiftHeaderIdx = swiftContent.indexOf(swiftHeader);
  if (swiftHeaderIdx === -1) {
    throw new Error(
      `Swift missing struct '${structDef.name}' with conformances '${expectedSwiftConformances}'.`,
    );
  }
  const swiftBlock = extractDelimitedBlock(
    swiftContent,
    swiftHeaderIdx,
    "{",
    "}",
  );

  const csharpHeader = `public sealed record ${structDef.name}(`;
  const csharpHeaderIdx = csharpContent.indexOf(csharpHeader);
  if (csharpHeaderIdx === -1) {
    throw new Error(`C# missing sealed record '${structDef.name}'.`);
  }
  const csharpBlock = extractDelimitedBlock(
    csharpContent,
    csharpHeaderIdx,
    "(",
    ")",
  );

  for (const field of structDef.fields) {
    verifyStructField(structDef.name, field, {
      tsBlock,
      swiftBlock,
      csharpBlock,
    });
  }
}

function verifyTaggedEnum(
  taggedEnum: ProtocolSpec["taggedEnums"][number],
  { tsIndex, swiftContent, csharpContent }: GeneratedSources,
): void {
  if (!tsIndex.includes(`export type ${taggedEnum.name} =`)) {
    throw new Error(`TS missing discriminated union '${taggedEnum.name}'.`);
  }
  if (
    !swiftContent.includes(
      `public enum ${taggedEnum.name}: Codable, Sendable, Equatable, Hashable {`,
    )
  ) {
    throw new Error(
      `Swift missing enum '${taggedEnum.name}' with required conformances.`,
    );
  }
  if (!csharpContent.includes(`public abstract record ${taggedEnum.name}`)) {
    throw new Error(`C# missing abstract record '${taggedEnum.name}'.`);
  }

  for (const variant of taggedEnum.variants) {
    const tsVariantPattern = new RegExp(
      `\\{\\s*type:\\s*"${variant.name}"[,;]\\s*args:\\s*${variant.payloadType}[,;]?\\s*\\}`,
      "u",
    );
    if (!tsVariantPattern.test(tsIndex)) {
      throw new Error(
        `TS '${taggedEnum.name}' missing variant '${variant.name}(${variant.payloadType})'.`,
      );
    }
    if (
      !swiftContent.includes(`= "${variant.name}"`) ||
      !swiftContent.includes(`(${variant.payloadType})`)
    ) {
      throw new Error(
        `Swift '${taggedEnum.name}' missing variant '${variant.name}(${variant.payloadType})'.`,
      );
    }
    const csharpVariant = `public sealed record ${variant.name}(${variant.payloadType} Args) : ${taggedEnum.name};`;
    if (!csharpContent.includes(csharpVariant)) {
      throw new Error(
        `C# '${taggedEnum.name}' missing variant '${variant.name}(${variant.payloadType})'.`,
      );
    }
  }
}

export async function verifyGeneratedParity(
  spec: ProtocolSpec,
  paths: {
    readonly tsIndexPath: string;
    readonly tsServerPath: string;
    readonly swiftPath: string;
    readonly csharpPath: string;
  },
): Promise<void> {
  for (const [label, filePath] of Object.entries(paths)) {
    const file = Bun.file(filePath);
    if (!(await file.exists())) {
      throw new Error(
        `Missing generated protocol file (${label}): ${filePath}`,
      );
    }
  }

  const [tsIndex, tsServer, swiftContent, csharpContent] = await Promise.all([
    Bun.file(paths.tsIndexPath).text(),
    Bun.file(paths.tsServerPath).text(),
    Bun.file(paths.swiftPath).text(),
    Bun.file(paths.csharpPath).text(),
  ]);

  if (tsIndex !== tsServer) {
    throw new Error(
      `Generated TypeScript protocol drift: ${paths.tsIndexPath} !== ${paths.tsServerPath}`,
    );
  }

  const sources = { tsIndex, swiftContent, csharpContent };
  for (const unitEnum of spec.unitEnums) {
    verifyUnitEnum(unitEnum, sources);
  }
  for (const structDef of spec.structs) {
    verifyStruct(structDef, sources);
  }
  for (const taggedEnum of spec.taggedEnums) {
    verifyTaggedEnum(taggedEnum, sources);
  }
}
