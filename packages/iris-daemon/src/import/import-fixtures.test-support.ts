import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { FreeHandGatewayRunner } from "#src/brain/agent-runner.ts";
import { ensureIrisDirectories, loadDaemonConfig } from "#src/config/paths.ts";
import { ApprovalBroker } from "#src/node/approval-broker.ts";
import { LocalJobsSeatbeltTarget } from "#src/node/seatbelt-target.ts";
import { createIrisApp } from "#src/server/app.ts";
import { FileSqliteSessionStore } from "#src/store/session-store.ts";

export function createImportTestHarness() {
  const dirs: string[] = [];
  const makeTempDir = async (prefix = "iris-import-test-"): Promise<string> => {
    const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
    dirs.push(dir);
    return dir;
  };
  const cleanup = async (): Promise<void> => {
    while (dirs.length > 0) {
      const dir = dirs.pop();
      if (dir !== undefined) await rm(dir, { recursive: true, force: true });
    }
  };
  const setupStore = async () => {
    const irisHome = await makeTempDir("iris-home-");
    const config = await loadDaemonConfig({ irisHome, fixtureMode: true });
    await ensureIrisDirectories(config);
    const store = new FileSqliteSessionStore(config);
    await store.initialize();
    return { config, store };
  };
  const setupApp = async () => {
    const { config, store } = await setupStore();
    const target = new LocalJobsSeatbeltTarget(config);
    const runner = new FreeHandGatewayRunner({ config, store, target });
    const broker = new ApprovalBroker({ config, store });
    const app = createIrisApp({ config, store, runner, broker });
    return { config, store, app };
  };
  return { makeTempDir, cleanup, setupStore, setupApp };
}

function crc32(data: Uint8Array): number {
  let crc = 0xff_ff_ff_ff;
  for (const byte of data) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xed_b8_83_20 : 0);
    }
  }
  return (crc ^ 0xff_ff_ff_ff) >>> 0;
}

export function buildStoreZip(
  entries: readonly { readonly name: string; readonly content: string }[],
): Uint8Array {
  const encoder = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;
  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.name);
    const dataBytes = encoder.encode(entry.content);
    const sum = crc32(dataBytes);
    const local = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04_03_4b_50, true);
    lv.setUint16(4, 20, true);
    lv.setUint32(14, sum, true);
    lv.setUint32(18, dataBytes.length, true);
    lv.setUint32(22, dataBytes.length, true);
    lv.setUint16(26, nameBytes.length, true);
    local.set(nameBytes, 30);
    localParts.push(local, dataBytes);

    const central = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02_01_4b_50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint32(16, sum, true);
    cv.setUint32(20, dataBytes.length, true);
    cv.setUint32(24, dataBytes.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    central.set(nameBytes, 46);
    centralParts.push(central);
    offset += local.length + dataBytes.length;
  }
  const centralSize = centralParts.reduce((acc, part) => acc + part.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06_05_4b_50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);

  const out = new Uint8Array(offset + centralSize + eocd.length);
  let cursor = 0;
  for (const part of [...localParts, ...centralParts, eocd]) {
    out.set(part, cursor);
    cursor += part.length;
  }
  return out;
}

export const CHATGPT_SHARD_0 = [
  {
    conversation_id: "cgpt-dag-1",
    title: "Branching Reasoning Chat",
    create_time: 1_730_000_000,
    update_time: 1_730_000_300,
    default_model_slug: "o3-mini",
    mapping: {
      root: { id: "root", parent: null, children: ["sys1"], message: null },
      sys1: {
        id: "sys1",
        parent: "root",
        children: ["u1"],
        message: {
          id: "sys1",
          author: { role: "system" },
          content: { content_type: "text", parts: ["You are ChatGPT."] },
        },
      },
      u1: {
        id: "u1",
        parent: "sys1",
        children: ["t1", "tool1"],
        message: {
          id: "u1",
          author: { role: "user" },
          create_time: 1_730_000_010,
          content: {
            content_type: "multimodal_text",
            parts: [
              {
                content_type: "image_asset_pointer",
                asset_pointer: "file://a",
              },
              "Inspect this architecture diagram for quantum-lattice-42",
            ],
          },
        },
      },
      t1: {
        id: "t1",
        parent: "u1",
        children: ["recap1"],
        message: {
          id: "t1",
          author: { role: "assistant" },
          create_time: 1_730_000_015,
          content: {
            content_type: "thoughts",
            thoughts: [
              {
                summary: "Analyze diagram",
                content: "Checking queue topology",
              },
            ],
          },
          metadata: { model_slug: "o3-mini" },
        },
      },
      recap1: {
        id: "recap1",
        parent: "t1",
        children: ["hid1"],
        message: {
          id: "recap1",
          author: { role: "assistant" },
          content: { content_type: "reasoning_recap", content: "Thought 2s" },
        },
      },
      hid1: {
        id: "hid1",
        parent: "recap1",
        children: ["a1"],
        message: {
          id: "hid1",
          author: { role: "assistant" },
          content: { content_type: "text", parts: ["Hidden internal note"] },
          metadata: { is_visually_hidden_from_conversation: true },
        },
      },
      a1: {
        id: "a1",
        parent: "hid1",
        children: [],
        message: {
          id: "a1",
          author: { role: "assistant" },
          create_time: 1_730_000_020,
          content: { content_type: "text", parts: ["Branch A uses Raft."] },
          metadata: { model_slug: "o3-mini" },
        },
      },
      tool1: {
        id: "tool1",
        parent: "u1",
        children: ["a2"],
        message: {
          id: "tool1",
          author: { role: "tool" },
          content: { content_type: "execution_output", text: "raw tool out" },
        },
      },
      a2: {
        id: "a2",
        parent: "tool1",
        children: [],
        message: {
          id: "a2",
          author: { role: "assistant" },
          create_time: 1_730_000_030,
          content: {
            content_type: "code",
            language: "ts",
            text: "export const branchB = true;",
          },
          metadata: { model_slug: "gpt-4o" },
        },
      },
    },
  },
];

export const CHATGPT_SHARD_1 = [
  {
    id: "cgpt-empty-1",
    title: "Empty Chat",
    create_time: 1_730_001_000,
    mapping: {
      root: { id: "root", parent: null, children: [], message: null },
    },
  },
  {
    conversation_id: "cgpt-shard-2",
    title: "Second Shard Quote",
    create_time: 1_730_002_000,
    update_time: 1_730_002_100,
    mapping: {
      u1: {
        id: "u1",
        parent: null,
        children: ["a1"],
        message: {
          id: "u1",
          author: { role: "user" },
          create_time: 1_730_002_001,
          content: { content_type: "text", parts: ["Cite the RFC"] },
        },
      },
      a1: {
        id: "a1",
        parent: "u1",
        children: [],
        message: {
          id: "a1",
          author: { role: "assistant" },
          create_time: 1_730_002_010,
          content: {
            content_type: "tether_quote",
            title: "RFC 9110",
            url: "https://example.com/rfc",
            text: "HTTP Semantics",
          },
        },
      },
    },
  },
];

export const CLAUDE_FIXTURE = [
  {
    uuid: "claude-uuid-1",
    name: "Cache Design",
    created_at: "2025-11-01T12:00:00.000000Z",
    updated_at: "2025-11-01T12:05:00.000000Z",
    chat_messages: [
      {
        uuid: "cm-1",
        sender: "human",
        text: "Review this cache plan",
        created_at: "2025-11-01T12:00:01.000000Z",
        attachments: [{ file_name: "cache-spec.md" }],
      },
      {
        uuid: "cm-2",
        sender: "assistant",
        text: "",
        created_at: "2025-11-01T12:00:10.000000Z",
        content: [
          { type: "thinking", thinking: "Evaluating LRU eviction." },
          { type: "text", text: "Use bounded LRU with TTL." },
        ],
      },
    ],
  },
];

export const GEMINI_JSON_FIXTURE = [
  {
    header: "Search",
    title: "Searched for weather",
    time: "2025-10-15T15:00:00Z",
  },
  {
    header: "Gemini Apps",
    title: "Prompted Later topic about Rust",
    time: "2025-10-15T15:30:00Z",
    safeHtmlItem: [{ html: "<p>Ownership &amp; lifetimes &lt;T&gt;</p>" }],
  },
  {
    header: "Gemini Apps",
    title: "Prompted Follow up on Raft",
    time: "2025-10-15T14:08:00Z",
    safeHtmlItem: [
      { html: "<p>It uses &quot;terms&quot; &amp; &#39;votes&#39;.</p>" },
    ],
  },
  {
    header: "Gemini Apps",
    title: "Prompted Explain Raft",
    time: "2025-10-15T14:00:00Z",
    safeHtmlItem: [{ html: "<p>Line one<br>Line two</p>" }],
  },
];

export const GEMINI_HTML_FIXTURE = `<div class="outer-cell"><div class="header-cell">Gemini Apps</div><div class="content-cell mdl-typography--body-1">Prompted HTML card test<br>Oct 16, 2025, 1:00:00 PM UTC<br><p>Answer &amp; details</p></div></div>`;

export const CHATGPT_PARENT_ONLY_FIXTURE = [
  {
    conversation_id: "cgpt-2026-parent-only",
    title: "2026 Parent-Only Chat",
    create_time: 1_798_000_000,
    update_time: 1_798_000_120,
    default_model_slug: "gpt-6.2-sol",
    mapping: {
      root: { id: "root", parent: null, children: [], message: null },
      u1: {
        id: "u1",
        parent: "root",
        children: [],
        message: {
          id: "u1",
          author: { role: "user" },
          create_time: 1_798_000_001,
          content: { content_type: "text", parts: ["Hello 2026"] },
        },
      },
      a1: {
        id: "a1",
        parent: "u1",
        children: [],
        message: {
          id: "a1",
          author: { role: "assistant" },
          create_time: 1_798_000_002,
          content: { content_type: "text", parts: ["First reply"] },
        },
      },
      a2: {
        id: "a2",
        parent: "u1",
        children: [],
        message: {
          id: "a2",
          author: { role: "assistant" },
          create_time: 1_798_000_005,
          content: {
            content_type: "text",
            parts: [
              'Regenerated reply \u{E200}genui\u{E202}{"citation":{"ref":"turn0"}}\u{E201}',
            ],
          },
        },
      },
    },
  },
];
