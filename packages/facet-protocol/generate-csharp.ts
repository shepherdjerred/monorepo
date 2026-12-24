import path from "node:path";

import {
  parseFacetProtocol,
  type ProtocolSpec,
  type ProtocolStruct,
  type ProtocolTaggedEnum,
  type ProtocolUnitEnum,
} from "./protocol-spec.ts";

const GENERATOR_NAME = "facet-protocol";
const GENERATOR_VERSION = "0.1.0";

function renderUnitEnum(unitEnum: ProtocolUnitEnum): string {
  const variantLines = unitEnum.variants
    .map((v) => `    /// <summary>${unitEnum.name}.${v}.</summary>\n    ${v},`)
    .join("\n");
  return `/// <summary>Generated protocol enum ${unitEnum.name}.</summary>
[GeneratedCode("${GENERATOR_NAME}", "${GENERATOR_VERSION}")]
[JsonConverter(typeof(JsonStringEnumConverter<${unitEnum.name}>))]
public enum ${unitEnum.name}
{
${variantLines}
}`;
}

function renderStruct(structDef: ProtocolStruct): string {
  const lastRequiredIndex = structDef.fields.findLastIndex(
    (field) => !field.optional,
  );

  const paramDocLines = structDef.fields.map(
    (field) =>
      `/// <param name="${field.pascalName}">Wire field <c>${field.rustName}</c>.</param>`,
  );

  const paramLines = structDef.fields.map((field, index) => {
    const comma = index < structDef.fields.length - 1 ? "," : "";
    if (field.optional) {
      const defaultSuffix = index > lastRequiredIndex ? " = null" : "";
      return `    [property: JsonPropertyName("${field.rustName}")]
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    ${field.csharpType} ${field.pascalName}${defaultSuffix}${comma}`;
    }
    return `    [property: JsonPropertyName("${field.rustName}")] ${field.csharpType} ${field.pascalName}${comma}`;
  });

  return `/// <summary>Generated protocol record ${structDef.name}.</summary>
${paramDocLines.join("\n")}
[GeneratedCode("${GENERATOR_NAME}", "${GENERATOR_VERSION}")]
public sealed record ${structDef.name}(
${paramLines.join("\n")}
);`;
}

function renderTaggedEnum(taggedEnum: ProtocolTaggedEnum): string {
  const converterName = `${taggedEnum.name}JsonConverter`;
  const variantRecords = taggedEnum.variants
    .map(
      (variant) =>
        `    /// <summary>${taggedEnum.name} variant ${variant.name}.</summary>\n    /// <param name="Args">Command arguments payload.</param>\n    [GeneratedCode("${GENERATOR_NAME}", "${GENERATOR_VERSION}")]\n    public sealed record ${variant.name}(${variant.payloadType} Args) : ${taggedEnum.name};`,
    )
    .join("\n\n");

  const readArms = taggedEnum.variants
    .map(
      (variant) =>
        `            "${variant.name}" => new ${taggedEnum.name}.${variant.name}(\n                DeserializeArgs<${variant.payloadType}>(argsElement, commandType, options)\n            ),`,
    )
    .join("\n");

  const writeCases = taggedEnum.variants
    .map(
      (variant) => `            case ${taggedEnum.name}.${variant.name} variant:
                writer.WriteString("${taggedEnum.tagKey}", "${variant.name}");
                writer.WritePropertyName("${taggedEnum.contentKey}");
                JsonSerializer.Serialize(writer, variant.Args, options);
                break;`,
    )
    .join("\n");

  return `/// <summary>Generated protocol discriminated union ${taggedEnum.name}.</summary>
[GeneratedCode("${GENERATOR_NAME}", "${GENERATOR_VERSION}")]
[JsonConverter(typeof(${converterName}))]
public abstract record ${taggedEnum.name}
{
    private ${taggedEnum.name}() { }

${variantRecords}
}

/// <summary>JSON converter for <see cref="${taggedEnum.name}"/>.</summary>
[GeneratedCode("${GENERATOR_NAME}", "${GENERATOR_VERSION}")]
public sealed class ${converterName} : JsonConverter<${taggedEnum.name}>
{
    /// <inheritdoc />
    public override ${taggedEnum.name} Read(
        ref Utf8JsonReader reader,
        Type typeToConvert,
        JsonSerializerOptions options
    )
    {
        if (reader.TokenType != JsonTokenType.StartObject)
        {
            throw new JsonException("Expected StartObject token for ${taggedEnum.name}.");
        }

        using var document = JsonDocument.ParseValue(ref reader);
        var root = document.RootElement;

        if (
            !root.TryGetProperty("${taggedEnum.tagKey}", out var typeElement)
            || typeElement.ValueKind != JsonValueKind.String
        )
        {
            throw new JsonException(
                "${taggedEnum.name} is missing required string property '${taggedEnum.tagKey}'."
            );
        }

        var commandType =
            typeElement.GetString()
            ?? throw new JsonException(
                "${taggedEnum.name} property '${taggedEnum.tagKey}' cannot be null."
            );

        if (
            !root.TryGetProperty("${taggedEnum.contentKey}", out var argsElement)
            || argsElement.ValueKind != JsonValueKind.Object
        )
        {
            throw new JsonException(
                $"${taggedEnum.name} '{commandType}' is missing required object property '${taggedEnum.contentKey}'."
            );
        }

        return commandType switch
        {
${readArms}
            _ => throw new JsonException($"Unknown ${taggedEnum.name} ${taggedEnum.tagKey} '{commandType}'."),
        };
    }

    /// <inheritdoc />
    public override void Write(
        Utf8JsonWriter writer,
        ${taggedEnum.name} value,
        JsonSerializerOptions options
    )
    {
        ArgumentNullException.ThrowIfNull(writer);
        ArgumentNullException.ThrowIfNull(value);

        writer.WriteStartObject();
        switch (value)
        {
${writeCases}
            default:
                throw new JsonException(
                    $"Unsupported ${taggedEnum.name} variant '{value.GetType().Name}'."
                );
        }
        writer.WriteEndObject();
    }

    private static TArgs DeserializeArgs<TArgs>(
        JsonElement argsElement,
        string commandType,
        JsonSerializerOptions options
    )
    {
        return argsElement.Deserialize<TArgs>(options)
            ?? throw new JsonException(
                $"${taggedEnum.name} '{commandType}' property '${taggedEnum.contentKey}' deserialized to null."
            );
    }
}`;
}

function renderFacetProtocolCSharp(spec: ProtocolSpec): string {
  const sections: string[] = [
    `// <auto-generated />
#nullable enable

using System;
using System.CodeDom.Compiler;
using System.Collections.Generic;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace TaskNotes.Protocol;`,
  ];

  for (const unitEnum of spec.unitEnums) {
    sections.push(renderUnitEnum(unitEnum));
  }

  for (const structDef of spec.structs) {
    sections.push(renderStruct(structDef));
  }

  for (const taggedEnum of spec.taggedEnums) {
    sections.push(renderTaggedEnum(taggedEnum));
  }

  sections.push(`/// <summary>Shared JSON serializer configuration for Facet protocol types.</summary>
[GeneratedCode("${GENERATOR_NAME}", "${GENERATOR_VERSION}")]
public static class FacetProtocolJson
{
    /// <summary>Default serializer options omitting null optional properties.</summary>
    public static JsonSerializerOptions Options { get; } =
        new() { DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull };
}`);

  return `${sections.join("\n\n")}\n`;
}

export async function writeFileIfChanged(
  filePath: string,
  content: string,
): Promise<boolean> {
  const file = Bun.file(filePath);
  if (await file.exists()) {
    const existing = await file.text();
    if (existing === content) {
      return false;
    }
  }
  await Bun.write(filePath, content);
  return true;
}

export async function generateCSharp(protocolDir: string): Promise<{
  readonly outputPath: string;
  readonly spec: ProtocolSpec;
  readonly updated: boolean;
}> {
  const rustPath = path.join(protocolDir, "src/lib.rs");
  const rustSource = await Bun.file(rustPath).text();
  const spec = parseFacetProtocol(rustSource);
  const csharpContent = renderFacetProtocolCSharp(spec);
  const outputPath = path.join(protocolDir, "generated/FacetProtocol.cs");
  const updated = await writeFileIfChanged(outputPath, csharpContent);
  return { outputPath, spec, updated };
}
