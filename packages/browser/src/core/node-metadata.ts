import type { Frame, Page } from "patchright-core";
import type { SnapshotNode } from "#contract/schemas.ts";
import type { BrowserEngineAdapter } from "#engine/adapter.ts";

const LOOKUP_TIMEOUT_MS = 2000;
const LOOKUP_BATCH = 25;

async function describeNode(
  adapter: BrowserEngineAdapter,
  target: Page | Frame,
  node: SnapshotNode,
): Promise<SnapshotNode> {
  try {
    const element = await adapter
      .resolveLocator(target, { ref: node.ref })
      .elementHandle({ timeout: LOOKUP_TIMEOUT_MS });
    try {
      const [tag, owner, child] = await Promise.all([
        element.evaluate((el: { localName: string }) => el.localName),
        element.ownerFrame(),
        element.contentFrame(),
      ]);
      return {
        ...node,
        tag,
        ...(owner === null ? {} : { frameUrl: owner.url() }),
        ...(child === null ? {} : { childFrameUrl: child.url() }),
      };
    } finally {
      await element.dispose();
    }
  } catch {
    // The page may drop an element after the snapshot. Absent metadata means
    // "not measured", so callers cannot match the node by tag or frame.
    return node;
  }
}

/** Adds each node's element tag, its frame URL, and the URL an iframe loads. */
export async function addNodeMetadata(
  adapter: BrowserEngineAdapter,
  target: Page | Frame,
  nodes: readonly SnapshotNode[],
): Promise<SnapshotNode[]> {
  const described: SnapshotNode[] = [];
  for (let start = 0; start < nodes.length; start += LOOKUP_BATCH) {
    const batch = nodes.slice(start, start + LOOKUP_BATCH);
    described.push(
      ...(await Promise.all(
        batch.map((node) => describeNode(adapter, target, node)),
      )),
    );
  }
  return described;
}
