import { describe, expect, test } from "vitest";
import { z } from "zod";
import {
  buildOnePasswordItemPayload,
  HOMELAB_VAULT_ID,
  MONARCH_SESSION_FIELD_LABEL,
  MONARCH_SESSION_ITEM_TITLE,
  syncSessionToOnePassword,
  type OpCommandRunner,
} from "./onepassword-sync.ts";
import type { MonarchSession } from "./session.ts";

const ItemPayloadSchema = z.object({
  title: z.string(),
  fields: z.array(
    z.object({
      label: z.string(),
      type: z.string(),
      value: z.string(),
    }),
  ),
});

const SAMPLE_SESSION: MonarchSession = {
  createdAt: "2026-12-22T22:00:00.000Z",
  cookies: [
    {
      name: "sessionid",
      value: "redacted-session",
      domain: ".monarch.com",
      path: "/",
      expires: 1_800_000_000,
      httpOnly: true,
      secure: true,
    },
    {
      name: "csrftoken",
      value: "redacted-csrf",
      domain: ".monarch.com",
      path: "/",
      expires: 1_800_000_000,
      httpOnly: false,
      secure: true,
    },
  ],
  headers: {
    "x-csrftoken": "redacted-csrf",
    "monarch-client": "web",
  },
};

function createRecordingRunner(
  listedItems: readonly { id: string; title: string }[],
  returnedItem: { id: string; title: string },
) {
  const calls: {
    readonly args: readonly string[];
    readonly stdinText?: string | undefined;
  }[] = [];
  const runOp: OpCommandRunner = async (input) => {
    calls.push(input);
    return JSON.stringify(
      input.args[1] === "list" ? listedItems : returnedItem,
    );
  };
  return { calls, runOp };
}

describe("syncSessionToOnePassword", () => {
  test("creates a new 1Password item via stdin JSON when absent", async () => {
    const { calls, runOp } = createRecordingRunner(
      [{ id: "other-id", title: "unrelated-item" }],
      { id: "new-item-id", title: MONARCH_SESSION_ITEM_TITLE },
    );

    const result = await syncSessionToOnePassword(SAMPLE_SESSION, { runOp });
    expect(result).toEqual({
      action: "created",
      itemId: "new-item-id",
      title: MONARCH_SESSION_ITEM_TITLE,
      vaultId: HOMELAB_VAULT_ID,
      cookieCount: 2,
    });
    expect(calls).toHaveLength(2);
    expect(calls[1]?.args).toEqual([
      "item",
      "create",
      "--vault",
      HOMELAB_VAULT_ID,
      "--format",
      "json",
      "-",
    ]);
    expect(calls[1]?.stdinText).toBe(
      buildOnePasswordItemPayload(SAMPLE_SESSION),
    );
    expect(calls[1]?.args.join(" ")).not.toContain("redacted-session");
  });

  test("updates the existing 1Password item via stdin JSON when present", async () => {
    const { calls, runOp } = createRecordingRunner(
      [{ id: "existing-id", title: MONARCH_SESSION_ITEM_TITLE }],
      { id: "existing-id", title: MONARCH_SESSION_ITEM_TITLE },
    );

    const result = await syncSessionToOnePassword(SAMPLE_SESSION, { runOp });
    expect(result).toEqual({
      action: "updated",
      itemId: "existing-id",
      title: MONARCH_SESSION_ITEM_TITLE,
      vaultId: HOMELAB_VAULT_ID,
      cookieCount: 2,
    });
    expect(calls[1]?.args).toEqual([
      "item",
      "edit",
      "existing-id",
      "--vault",
      HOMELAB_VAULT_ID,
      "--format",
      "json",
    ]);
    const parsedPayload = ItemPayloadSchema.parse(
      JSON.parse(calls[1]?.stdinText ?? "{}"),
    );
    expect(parsedPayload.title).toBe(MONARCH_SESSION_ITEM_TITLE);
    expect(parsedPayload.fields[0]?.label).toBe(MONARCH_SESSION_FIELD_LABEL);
    expect(parsedPayload.fields[0]?.type).toBe("CONCEALED");
    expect(JSON.parse(parsedPayload.fields[0]?.value ?? "{}")).toEqual(
      SAMPLE_SESSION,
    );
  });
});
