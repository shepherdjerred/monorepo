import type { SessionMeta } from "@shepherdjerred/iris-protocol/sessions";
import { IrisUiStreamExtractor } from "@shepherdjerred/iris-ui/stream-extractor";
import {
  emitExtractedChunks,
  type RunHandle,
} from "#src/brain/runner-helpers.ts";
import { emitRunCompletedEvent } from "#src/brain/turn-step.ts";
import type { FileSqliteSessionStore } from "#src/store/session-store.ts";

export async function runFixtureAssistantTurn(
  store: FileSqliteSessionStore,
  session: SessionMeta,
  run: RunHandle,
  modelId: string,
): Promise<void> {
  const extractor = new IrisUiStreamExtractor();
  const demoResponse = [
    "Here is a quick interactive preview from Iris fixture mode:",
    "",
    "```iris-ui",
    "const [amount, setAmount] = useState(50);",
    "return (",
    '  <Card title="Iris Fixture Widget" subtitle="Interactive sandbox verification">',
    '    <Slider key="amt" label="Amount" min={10} max={200} value={amount} unit="%" onChange={(v) => setAmount(v)} />',
    '    <Metric label="Selected" value={String(amount) + "%"} />',
    '    <Button key="send" variant="primary" label="Confirm" onClick={() => iris.send("Confirmed " + amount + "%")} />',
    "  </Card>",
    ");",
    "```",
  ].join("\n");

  for (const piece of demoResponse.match(/.{1,36}/gsu) ?? []) {
    if (run.controller.signal.aborted) throw new Error("Aborted");
    await emitExtractedChunks(store, session.id, run, extractor.push(piece));
    await Bun.sleep(10);
  }
  await emitExtractedChunks(store, session.id, run, extractor.flush());
  await emitRunCompletedEvent({
    store,
    sessionId: session.id,
    run,
    metadata: { modelId, durationMs: 120 },
  });
}
