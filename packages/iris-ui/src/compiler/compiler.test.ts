import { afterEach, describe, expect, it } from "vitest";
import { autoCloseStreamingJsx } from "#src/compiler/auto-close.ts";
import { compileIrisUi } from "#src/compiler/compile.ts";
import { IrisUiStreamExtractor } from "#src/compiler/stream-extractor.ts";
import {
  canvasColorWithAlpha,
  resolveVizColor,
} from "#src/react/viz-colors.ts";
import { IrisSandboxHost } from "#src/sandbox/sandbox-host.ts";

let activeHost: IrisSandboxHost | null = null;

afterEach(() => {
  activeHost?.dispose();
  activeHost = null;
});

describe("autoCloseStreamingJsx", () => {
  it("closes nested open JSX tags, lowercase SVG tags, and fragments", () => {
    const partial = `<Card title="Budget"><Stack><Metric label="Food" value="$320" /><Tex`;
    expect(autoCloseStreamingJsx(partial)).toBe(
      `<Card title="Budget"><Stack><Metric label="Food" value="$320" /></Stack></Card>`,
    );

    const svgPartial = `<Stage title="MOSFET"><svg viewBox="0 0 640 240"><g><rect x={10} y={10} width={20} height={20} /><cir`;
    expect(autoCloseStreamingJsx(svgPartial)).toBe(
      `<Stage title="MOSFET"><svg viewBox="0 0 640 240"><g><rect x={10} y={10} width={20} height={20} /></g></svg></Stage>`,
    );
  });
});

describe("compileIrisUi & Web Worker sandbox", () => {
  it("rejects raw HTML tags, dangerous SVG tags, and forbidden ambient globals", () => {
    expect(compileIrisUi(`<script>alert(1)</script>`).ok).toBe(false);
    expect(compileIrisUi(`<div><Text>nope</Text></div>`).ok).toBe(false);
    expect(
      compileIrisUi(
        `<svg viewBox="0 0 100 100"><foreignObject><div /></foreignObject></svg>`,
      ).ok,
    ).toBe(false);
    expect(
      compileIrisUi(
        `const x = fetch("https://evil.test"); return <Card><Text>{x}</Text></Card>;`,
      ).ok,
    ).toBe(false);
    expect(
      compileIrisUi(
        `const p = ({}).constructor; return <Card><Text>{String(p)}</Text></Card>;`,
      ).ok,
    ).toBe(false);
    expect(
      compileIrisUi(
        `const s = \`leak \${window.location}\`; return <Card><Text>{s}</Text></Card>;`,
      ).ok,
    ).toBe(false);
  });

  it("allows ordinary English words like process/window/self inside JSX text and string labels", async () => {
    const compiled = compileIrisUi(`
      <Stage title="Silicon fabrication process" subtitle="Sliding window self-attention">
        <Text>Import the wafer document and fetch readings calmly.</Text>
      </Stage>
    `);
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) return;

    activeHost = new IrisSandboxHost({ watchdogMs: 500 });
    const res = await activeHost.loadProgram("w-words", compiled.compiledCode);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(JSON.stringify(res.tree)).toContain("Silicon fabrication process");
  });

  it("compiles lowercase SVG schematics, local helper components, export default, and fragments", async () => {
    const compiled = compileIrisUi(`
      function Electron({ cx, cy }) {
        return <circle cx={cx} cy={cy} r={4} fill="blue" />;
      }
      export default function MosfetView() {
        const [gate, setGate] = useState("Low");
        return (
          <Stage title="MOSFET">
            <SegmentedControl key="gate" label="Gate" options={["Low", "High"]} value={gate} onChange={setGate} />
            <svg viewBox="0 0 300 120">
              <rect x={10} y={40} width={280} height={60} fill="surface-muted" />
              {gate === "High" ? (
                <>
                  <Electron cx={80} cy={55} />
                  <Electron cx={150} cy={55} />
                </>
              ) : null}
              <text x={150} y={90} textAnchor="middle" fill="ink">{gate}</text>
            </svg>
          </Stage>
        );
      }
    `);
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) return;

    activeHost = new IrisSandboxHost({ watchdogMs: 500 });
    const initial = await activeHost.loadProgram(
      "msg1:ui-1",
      compiled.compiledCode,
    );
    expect(initial.ok).toBe(true);
    if (!initial.ok) return;
    expect(JSON.stringify(initial.tree)).toContain('"type":"Svg"');
    expect(JSON.stringify(initial.tree)).not.toContain('"type":"SvgCircle"');

    const toggled = await activeHost.invokeEvent("msg1:ui-1", "gate:onChange", [
      "High",
    ]);
    expect(toggled.ok).toBe(true);
    if (!toggled.ok) return;
    expect(JSON.stringify(toggled.tree)).toContain('"type":"SvgCircle"');

    // A second widget instance keeps completely independent hook state.
    const second = await activeHost.loadProgram(
      "msg2:ui-1",
      compiled.compiledCode,
    );
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(JSON.stringify(second.tree)).not.toContain('"type":"SvgCircle"');
  });

  it("drives usePlayback via tick, respects reducedMotion, and supports reset", async () => {
    const compiled = compileIrisUi(`
      const pb = usePlayback({ playing: true, duration: 2, fps: 20 });
      return (
        <Stage title="Wave">
          <PlaybackControls key="pb" playing={pb.playing} time={pb.time} duration={2} onToggle={pb.toggle} onReset={pb.reset} />
          <Metric label="t" value={pb.time.toFixed(2)} />
        </Stage>
      );
    `);
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) return;

    activeHost = new IrisSandboxHost({ watchdogMs: 500 });
    const reduced = await activeHost.loadProgram(
      "w-pb-rm",
      compiled.compiledCode,
      {
        reducedMotion: true,
      },
    );
    expect(reduced.ok).toBe(true);
    if (reduced.ok) expect(reduced.playback.active).toBe(false);

    const playing = await activeHost.loadProgram(
      "w-pb",
      compiled.compiledCode,
      {
        reducedMotion: false,
      },
    );
    expect(playing.ok).toBe(true);
    if (!playing.ok) return;
    expect(playing.playback.active).toBe(true);

    const ticked = await activeHost.tick("w-pb", 0.25);
    expect(ticked.ok).toBe(true);
    if (!ticked.ok) return;
    expect(JSON.stringify(ticked.tree)).toContain("0.25");

    const reset = await activeHost.resetWidget("w-pb");
    expect(reset.ok).toBe(true);
    if (!reset.ok) return;
    expect(JSON.stringify(reset.tree)).toContain("0.00");
  });

  it("preserves slider state across streaming revisions in Web Worker", async () => {
    const rev1 = compileIrisUi(
      `const [pct, setPct] = useState(20);
       return (
         <Card title="Tip Calculator">
           <Slider key="tip" label="Tip" min={10} max={30} value={pct} onChange={(v) => setPct(v)} />
           <Metric label="Total" value={"$" + (100 + pct)} />
         </Card>
       );`,
    );
    expect(rev1.ok).toBe(true);
    if (!rev1.ok) return;

    activeHost = new IrisSandboxHost({ watchdogMs: 500 });
    const initial = await activeHost.loadProgram("w-tip", rev1.compiledCode);
    expect(initial.ok).toBe(true);

    const updated = await activeHost.invokeEvent("w-tip", "tip:onChange", [28]);
    expect(updated.ok).toBe(true);
    if (!updated.ok) return;
    expect(JSON.stringify(updated.tree)).toContain("$128");

    const rev2 = compileIrisUi(
      `const [pct, setPct] = useState(20);
       return (
         <Card title="Tip Calculator">
           <Slider key="tip" label="Tip" min={10} max={30} value={pct} onChange={(v) => setPct(v)} />
           <Metric label="Total" value={"$" + (100 + pct)} />
           <Button key="apply" label="Apply" onClick={() => iris.send("Apply tip " + pct + "%")} />
         </Card>
       );`,
    );
    expect(rev2.ok).toBe(true);
    if (!rev2.ok) return;

    const afterRev2 = await activeHost.loadProgram("w-tip", rev2.compiledCode);
    expect(afterRev2.ok).toBe(true);
    if (!afterRev2.ok) return;
    expect(JSON.stringify(afterRev2.tree)).toContain("$128");

    const clicked = await activeHost.invokeEvent("w-tip", "apply:onClick", []);
    expect(clicked.ok).toBe(true);
    if (!clicked.ok) return;
    expect(clicked.actions).toEqual([{ kind: "send", text: "Apply tip 28%" }]);
  });

  it("supports JS Math and Map globals alongside <Math> and <Map> JSX tags", async () => {
    const compiled = compileIrisUi(
      `const lookup = new Map([["pow", Math.round(Math.pow(2, 5))]]);
       return (
         <Card title="Globals + Components">
           <Text>{"Val=" + String(lookup.get("pow"))}</Text>
           <Math tex="x^2 + 1" display />
           <Map title="Seattle" markers={[{ lat: 47.6205, lng: -122.3493, label: "Space Needle" }]} />
         </Card>
       );`,
    );
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) return;

    activeHost = new IrisSandboxHost({ watchdogMs: 500 });
    const result = await activeHost.loadProgram(
      "w-globals",
      compiled.compiledCode,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const serialized = JSON.stringify(result.tree);
    expect(serialized).toContain("Val=32");
    expect(serialized).toContain('"type":"Math"');
    expect(serialized).toContain('"type":"Map"');
  });
});

describe("resolveVizColor", () => {
  it("resolves semantic tokens, scopes local url(#id) refs, and blocks external URLs", () => {
    expect(resolveVizColor("blue")).toBe("var(--iris-viz-blue)");
    expect(resolveVizColor("emerald-soft")).toBe(
      "var(--iris-viz-emerald-soft)",
    );
    expect(resolveVizColor("url(#grad1)", "w1")).toBe("url(#w1-grad1)");
    expect(
      resolveVizColor("url(https://evil.example/x.svg)", "w1"),
    ).toBeUndefined();
    expect(
      resolveVizColor(["java", "script:alert(1)"].join(""), "w1"),
    ).toBeUndefined();
    expect(canvasColorWithAlpha("rgb(96, 165, 250)", 0.2)).toBe(
      "rgba(96, 165, 250, 0.2)",
    );
    expect(canvasColorWithAlpha("#2563eb", 0.16)).toBe(
      "rgba(37, 99, 235, 0.16)",
    );
  });
});

describe("IrisUiStreamExtractor", () => {
  it("extracts iris-ui fences cleanly while leaving standard tsx code fences intact", () => {
    const extractor = new IrisUiStreamExtractor();
    const chunks = [
      ...extractor.push("Here is an example:\n\n```tsx\nconst x = 1;\n```\n\n"),
      ...extractor.push(
        '```iris-ui\n<Card title="Demo"><Text>Hello</Text></Card>\n```\n\nDone.',
      ),
      ...extractor.flush(),
    ];

    const textCombined = chunks
      .filter((chunk) => chunk.kind === "text")
      .map((chunk) => chunk.delta)
      .join("");
    expect(textCombined).toContain("```tsx\nconst x = 1;\n```");
    expect(textCombined).toContain("Done.");

    const widgets = chunks.filter((chunk) => chunk.kind === "ui_widget");
    expect(widgets.at(-1)?.status).toBe("ready");
  });
});
