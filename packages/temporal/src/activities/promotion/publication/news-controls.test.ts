import { describe, expect, it, vi } from "vitest";
import { harness } from "#activities/promotion/tool-test-support.ts";
import { readPromotionState } from "#activities/promotion/store.ts";

const body = "This week, the new village opened for exploration.";

describe("approved promotion news", () => {
  it("preserves the listing body, rejects unapproved actions and submits once", async () => {
    const test = await harness(false, false, 80, {
      targetId: "minecraft-mp",
      news: { body },
    });
    test.control.mockResolvedValue({
      ref: "e1",
      role: "textbox",
      name: "Description",
      tag: "textarea",
    });
    test.attribute.mockImplementation((_ref, name) =>
      Promise.resolve(name === "name" ? "description" : null),
    );
    test.journal.observe({ url: test.target.url, text: "Existing listing" });
    await expect(
      test.handle({
        endpoint: "action",
        body: { kind: "fill", ref: "e1", text: "Unapproved rewrite" },
      }),
    ).rejects.toThrow("Only the approved news body");
    expect(test.action).not.toHaveBeenCalled();
    await test.handle({
      endpoint: "action",
      body: { kind: "fill", ref: "e1", text: body },
    });
    test.journal.observe({
      url: test.target.url,
      text: `Preview of staged field: ${body}`,
    });
    const submit = { kind: "click", ref: "e2", submit: true };
    test.control.mockResolvedValue({ ref: "e2", role: "button", name: "Save" });
    await test.handle({ endpoint: "action", body: submit });
    await expect(
      test.handle({ endpoint: "action", body: submit }),
    ).rejects.toThrow("one submission");
    expect(test.action.mock.calls).toEqual([
      [{ kind: "fill", ref: "e1", text: `Existing listing\n\n${body}` }],
      [submit],
    ]);
    const state = await readPromotionState(test.store, test.target.id);
    expect(
      state.attempts[0]?.beforeSubmission.map((page) => page.text),
    ).toEqual(["Existing listing"]);
  });

  it("requires a baseline from the intended public placement before writing", async () => {
    const test = await harness(false, false, 80, {
      targetId: "pmc-forum",
      news: { body },
    });
    test.control.mockResolvedValue({
      ref: "e1",
      role: "textbox",
      name: "Reply",
      tag: "textarea",
    });
    await expect(
      test.handle({
        endpoint: "action",
        body: { kind: "fill", ref: "e1", text: body },
      }),
    ).rejects.toThrow("public placement");
    expect(test.action).not.toHaveBeenCalled();
  });

  it("does not accept a dialog as the public placement's baseline", async () => {
    const test = await harness(false, false, 80, {
      targetId: "topg",
      news: { body },
    });
    test.control.mockResolvedValue({
      ref: "e1",
      role: "textbox",
      name: "Changelog",
      tag: "textarea",
    });
    const fill = {
      endpoint: "action",
      body: { kind: "fill", ref: "e1", text: body },
    };
    const observe = (dialogScoped: boolean) => {
      test.journal.observe({
        url: test.target.url,
        text: JSON.stringify({
          snapshot: { nodes: [{ name: "Earlier changelog" }], dialogScoped },
        }),
      });
    };
    observe(true);
    await expect(test.handle(fill)).rejects.toThrow("public placement");
    expect(test.action).not.toHaveBeenCalled();
    observe(false);
    await test.handle(fill);
    expect(test.action).toHaveBeenCalledOnce();
  });

  it("requires the approved changelog title before submitting", async () => {
    const title = "New village";
    const test = await harness(false, false, 80, {
      targetId: "topg",
      news: { body, title },
    });
    test.journal.observe({ url: test.target.url, text: "Earlier changelog" });
    test.control.mockResolvedValue({
      ref: "e1",
      role: "textbox",
      name: "Changelog",
      tag: "textarea",
    });
    await test.handle({
      endpoint: "action",
      body: { kind: "fill", ref: "e1", text: body },
    });
    const submit = {
      endpoint: "action",
      body: { kind: "click", ref: "e3", submit: true },
    };
    test.control.mockResolvedValue({
      ref: "e3",
      role: "button",
      name: "Publish",
    });
    await expect(test.handle(submit)).rejects.toThrow(
      "observed submit control",
    );
    test.control.mockResolvedValue({
      ref: "e2",
      role: "textbox",
      name: "Title",
      tag: "input",
    });
    await test.handle({
      endpoint: "action",
      body: { kind: "fill", ref: "e2", text: title },
    });
    test.control.mockResolvedValue({
      ref: "e3",
      role: "button",
      name: "Publish",
    });
    await test.handle(submit);
    expect(test.action).toHaveBeenCalledTimes(3);
  });
});

it("does not create a submission checkpoint when the observed Reddit flair picker is occluded", async () => {
  const test = await harness(false, false, 80, {
    targetId: "reddit-mcservers",
  });
  test.flair.mockResolvedValue(true);
  test.action.mockRejectedValueOnce(new Error("element is occluded"));
  const before = vi.spyOn(test.journal, "beforeMutation");
  await expect(
    test.handle({
      endpoint: "action",
      body: { kind: "click", ref: "e1" },
    }),
  ).rejects.toThrow("element is occluded");
  expect(before).not.toHaveBeenCalled();
});
