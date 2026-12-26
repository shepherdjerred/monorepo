import { z } from "zod/v4";
import { redactPromotionUrls } from "#activities/promotion/redaction.ts";
import { assertPromotionScreenshot } from "./browser-controls.ts";

export async function readPromotionScreenshot(
  path: string,
  request: (suffix: string) => Promise<Response>,
): Promise<Uint8Array> {
  const response = await request(`${path}/screenshot?format=png&raw=true`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  assertPromotionScreenshot(bytes);
  return bytes;
}

export async function readPairedPromotionReceipt(
  path: string,
  tabId: string,
  request: (suffix: string) => Promise<unknown>,
) {
  return parsePairedPromotionReceipt(await request(`${path}/capture`), tabId);
}

const PairedCapture = z.object({
  url: z.url(),
  tabId: z.string(),
  status: z.literal("ok"),
  capturedAt: z.iso.datetime(),
  epoch: z.object({
    frameId: z.string().min(1),
    loaderId: z.string().min(1),
    domEpoch: z.string().min(1),
  }),
  pairing: z.object({
    navigated: z.literal(false),
    captureDurationMs: z.number().int().nonnegative(),
  }),
  omittedFrames: z.number().int().nonnegative(),
  untrustedContent: z.literal(true),
  idpiNotice: z.string().min(1),
  idpiWarning: z.never().optional(),
  image: z.object({
    format: z.literal("png"),
    coordinateSpace: z.literal("viewport"),
    bytes: z.number().int().positive(),
    base64: z.base64().max(14_000_000),
  }),
  snapshot: z.object({
    filter: z.literal("all"),
    nodeCount: z.number().int().positive(),
    nodes: z
      .array(
        z.object({
          ref: z.string(),
          role: z.string(),
          name: z.string().optional(),
          tag: z.string().nullable().optional(),
          depth: z.number().int().nonnegative().optional(),
        }),
      )
      .max(3000),
  }),
});

export function parsePairedPromotionReceipt(raw: unknown, tabId: string) {
  const pair = PairedCapture.parse(raw);
  if (pair.tabId !== tabId)
    throw new Error("Paired receipt came from a different browser tab");
  const bytes = Buffer.from(pair.image.base64, "base64");
  assertPromotionScreenshot(bytes);
  const refs = new Set(pair.snapshot.nodes.map((node) => node.ref));
  if (
    bytes.length !== pair.image.bytes ||
    refs.size !== pair.snapshot.nodeCount ||
    pair.snapshot.nodes.length !== pair.snapshot.nodeCount
  )
    throw new Error("Incomplete paired receipt capture");
  const text = redactPromotionUrls(
    JSON.stringify({
      snapshot: {
        nodes: pair.snapshot.nodes,
        idpiNotice: pair.idpiNotice,
        untrustedContent: true,
        omittedFrames: pair.omittedFrames,
        dialogScoped: false,
      },
      scope: {},
      timestamps: [],
    }),
  );
  if (text.length > 120_000)
    throw new Error("Paired receipt exceeds observation size limit");
  return {
    url: pair.url,
    text,
    bytes,
    nodes: pair.snapshot.nodes,
    capturedAt: pair.capturedAt,
    frameId: pair.epoch.frameId,
    loaderId: pair.epoch.loaderId,
    captureDurationMs: pair.pairing.captureDurationMs,
    omittedFrames: pair.omittedFrames,
  };
}

/** Whether a control is drawn, in view, and enabled. */
export async function readControlState(
  json: (suffix: string) => Promise<unknown>,
  tab: string,
  ref: string,
) {
  const query = new URLSearchParams({ selector: ref, checked: "true" });
  const visible = z
    .object({ visible: z.boolean(), onScreen: z.boolean().optional() })
    .parse(await json(`${tab}/visible?${query.toString()}`));
  const { enabled } = z
    .object({ enabled: z.boolean() })
    .parse(await json(`${tab}/enabled?${query.toString()}`));
  return {
    rendered: visible.visible,
    onScreen: visible.onScreen ?? null,
    enabled,
  };
}
