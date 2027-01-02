import type { Bot } from "mineflayer";
import nbt from "prismarine-nbt";
import { z } from "zod";
import { waitUntil } from "#e2e/harness/bot.ts";

/** The play packet a client answers a dialog's custom button with, in this protocol. */
const CUSTOM_CLICK = 0x44;

const TextSchema = z.object({ type: z.literal("string"), value: z.string() });
const LabelSchema = z.union([
  TextSchema,
  z.object({
    type: z.literal("compound"),
    value: z.object({ text: TextSchema }),
  }),
]);
const ButtonSchema = z.object({
  label: LabelSchema,
  action: z.object({
    type: z.literal("compound"),
    value: z.object({
      id: TextSchema,
      additions: z.custom<nbt.NBT>(
        (value) => z.object({ type: z.string() }).safeParse(value).success,
      ),
    }),
  }),
});
const ShownSchema = z.object({
  dialog: z.object({
    data: z.object({
      value: z.object({
        actions: z.object({
          value: z.object({ value: z.array(ButtonSchema) }),
        }),
      }),
    }),
  }),
});

type Button = z.infer<typeof ButtonSchema>;

function labelOf({ label }: Button): string {
  return label.type === "string" ? label.value : label.value.text.value;
}

/** Keeps the buttons of the dialog the player saw last. */
export function watchDialogs(bot: Bot): { current: readonly Button[] } {
  const shown: { current: readonly Button[] } = { current: [] };
  bot._client.on("show_dialog", (packet: unknown) => {
    shown.current =
      ShownSchema.parse(packet).dialog.data.value.actions.value.value;
  });
  return shown;
}

function varint(value: number): Buffer {
  const bytes: number[] = [];
  let left = value;
  while (left > 0x7f) {
    bytes.push((left & 0x7f) | 0x80);
    left >>>= 7;
  }
  bytes.push(left);
  return Buffer.from(bytes);
}

/**
 * Presses a dialog button as the client does. The protocol library has this packet's data wrong: it
 * is a tag behind its length, not behind a flag.
 */
export async function press(
  bot: Bot,
  shown: { readonly current: readonly Button[] },
  label: string,
): Promise<void> {
  const find = () => shown.current.find((button) => labelOf(button) === label);
  await waitUntil(`the button "${label}"`, () => find() !== undefined);
  const { id, additions } = find()?.action.value ?? {};
  if (id === undefined || additions === undefined)
    throw new Error(`The button "${label}" went away`);
  const named = nbt.writeUncompressed({ ...additions, name: "" }, "big");
  // A tag on the network has no name, so its two bytes of name length go.
  const tag = Buffer.concat([named.subarray(0, 1), named.subarray(3)]);
  const name = Buffer.from(id.value, "utf8");
  bot._client.writeRaw(
    Buffer.concat([
      varint(CUSTOM_CLICK),
      varint(name.length),
      name,
      varint(tag.length),
      tag,
    ]),
  );
}
