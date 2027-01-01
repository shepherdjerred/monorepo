import { format } from "oxfmt";
import { z } from "zod";
import {
  Acknowledgement,
  ChangeBatch,
  CodeReply,
  CodeRequest,
  ConnectClaims,
  LoginClaims,
  NoticeBatch,
  Snapshot,
} from "#account/contract.ts";

const schemas = {
  Acknowledgement,
  ChangeBatch,
  CodeReply,
  CodeRequest,
  ConnectClaims,
  LoginClaims,
  NoticeBatch,
  Snapshot,
};
const definitions = Object.fromEntries(
  Object.entries(schemas).map(([name, schema]) => {
    const { $schema: _dialect, ...definition } = z.toJSONSchema(schema);
    return [name, definition];
  }),
);
const output = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  title: "Storm Account v1",
  $defs: definitions,
};
const name = "web-settings-v1.schema.json";
const { code, errors } = await format(name, JSON.stringify(output), {
  printWidth: 80,
});
if (errors.length > 0)
  throw new Error("Could not format the web settings schema");
await Bun.write(new URL(`../contracts/${name}`, import.meta.url), code, {
  createPath: true,
});
