import { writeFileIfChanged } from "./generate-csharp.ts";
import { parseFacetProtocol } from "./protocol-spec.ts";
import { PROTOCOL_PATHS, renderGeneratedFiles } from "./render-outputs.ts";
import { verifyGeneratedParity } from "./verify-parity.ts";

function verifyParserFailLoudlyInvariants(): void {
  let threwBadType = false;
  try {
    parseFacetProtocol(`
      #[typeshare]
      pub struct Bad {
          pub count: u64,
      }
    `);
  } catch {
    threwBadType = true;
  }
  if (!threwBadType) {
    throw new Error(
      "Parser invariant failure: expected unrecognized Rust field type 'u64' to throw.",
    );
  }

  let threwBadSerde = false;
  try {
    parseFacetProtocol(`
      #[typeshare]
      #[serde(rename_all = "camelCase")]
      pub struct BadSerde {
          pub id: String,
      }
    `);
  } catch {
    threwBadSerde = true;
  }
  if (!threwBadSerde) {
    throw new Error(
      "Parser invariant failure: expected unhandled #[serde(...)] attribute to throw.",
    );
  }
}

verifyParserFailLoudlyInvariants();

const typeshareBin = Bun.which("typeshare");
const { files, spec } = await renderGeneratedFiles(typeshareBin);
// `Bun.write` creates missing parent directories.
await Promise.all(
  files.map((file) => writeFileIfChanged(file.path, file.content)),
);

if (typeshareBin === null) {
  process.stdout.write(
    "typeshare CLI not found in PATH; verifying pre-generated protocol files.\n",
  );
}

await verifyGeneratedParity(spec, PROTOCOL_PATHS);

process.stdout.write(
  typeshareBin === null
    ? "Facet protocol parity check passed.\n"
    : "Facet protocol code generation completed successfully.\n",
);
