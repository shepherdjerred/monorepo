import { describe, expect, it, vi } from "vitest";
import { harness } from "#activities/promotion/tool-test-support.ts";
import { readPromotionState } from "#activities/promotion/store.ts";
import { MCSERVERS_COMPOSER_URL } from "#activities/promotion/reddit-discovery/browser-scripts.ts";
import { PromotionBrowserHttpError } from "./browser-http-error.ts";

const occluded = new PromotionBrowserHttpError(
  "/v1/tabs/page/action",
  422,
  '{"code":"element_occluded","error":"action click: element is occluded: top=r-post-flairs-modal","retryable":true,"dispatched":false}',
);

async function composer(preview = false, url = MCSERVERS_COMPOSER_URL) {
  const test = await harness(preview, false, 80, {
    targetId: "reddit-mcservers",
  });
  test.currentUrl.mockResolvedValue(url);
  test.control.mockImplementation((ref) =>
    Promise.resolve(
      ref === "e1"
        ? { ref, role: "radio", tag: "input", name: "SMP" }
        : ref === "e2"
          ? { ref, role: "button", tag: "button", name: "Post" }
          : { ref, role: "textbox", tag: "textarea", name: "Title" },
    ),
  );
  const focused = vi.spyOn(test.browser, "focusedControl");
  const act = (body: Record<string, unknown>) =>
    test.handle({ endpoint: "action", body });
  const attempts = async () => {
    const state = await readPromotionState(test.store, "reddit-mcservers");
    return state.attempts;
  };
  return { ...test, focused, act, attempts };
}

const radio = {
  tag: "input",
  type: "radio",
  role: null,
  name: "SMP",
  inPicker: true,
};
const post = {
  tag: "button",
  type: "button",
  role: null,
  name: "Post",
  inPicker: false,
};

describe("Reddit composer controls", () => {
  it("returns the browser's error for a refused flair click, then selects by keyboard", async () => {
    const test = await composer();
    test.action.mockRejectedValueOnce(occluded);
    await expect(test.act({ kind: "click", ref: "e1" })).rejects.toMatchObject({
      code: "click_refused",
      dispatchState: "not_started",
      message: expect.stringContaining("top=r-post-flairs-modal"),
    });
    test.focused.mockResolvedValue(radio);
    await test.act({ kind: "press", ref: "e1", key: "Space" });
    expect(test.action.mock.calls.slice(1)).toEqual([
      [{ kind: "focus", ref: "e1" }],
      [{ kind: "press", key: " " }],
    ]);
    expect(test.preparePointer).not.toHaveBeenCalled();
    expect(await test.attempts()).toEqual([]);
  });

  it("pastes the post body and reports an editor that did not keep it", async () => {
    const test = await composer();
    test.control.mockResolvedValue({
      ref: "e4",
      role: "textbox",
      tag: "div",
      name: "Post body text field",
    });
    const scripts: string[] = [];
    let complete = true;
    vi.spyOn(test.browser, "redditReader").mockReturnValue({
      currentUrl: vi.fn(),
      snapshot: vi.fn(),
      evaluate: (script) => {
        scripts.push(script);
        return Promise.resolve({ text: "Join us", complete });
      },
    });
    const fill = { kind: "fill", ref: "e4", text: "**Join** us" };
    await expect(test.act(fill)).resolves.toEqual({ text: "Join us" });
    expect(scripts.join("")).toContain("<strong>Join</strong> us");
    expect(test.action).not.toHaveBeenCalled();

    complete = false;
    await expect(test.act(fill)).rejects.toThrow("complete body");
    expect(await test.attempts()).toEqual([]);
  });

  it("creates one attempt at the final submit and refuses a second", async () => {
    const test = await composer(false, `${MCSERVERS_COMPOSER_URL}?type=TEXT`);
    test.action.mockRejectedValueOnce(new Error("Field was replaced"));
    const fill = { kind: "fill", ref: "e3", text: "Title" };
    await expect(test.act(fill)).rejects.toThrow("Field was replaced");
    await test.act(fill);
    expect(await test.attempts()).toEqual([]);

    // A refused click sends nothing, so the keyboard may still submit once.
    test.action.mockRejectedValueOnce(occluded);
    await expect(test.act({ kind: "click", ref: "e2" })).rejects.toMatchObject({
      code: "click_refused",
    });
    test.focused.mockResolvedValue(post);
    await test.act({ kind: "press", ref: "e2", key: "Enter" });
    expect(await test.attempts()).toMatchObject([{ status: "uncertain" }]);
    await expect(
      test.act({ kind: "press", ref: "e2", key: "Enter" }),
    ).rejects.toThrow("already submitted");
    await expect(test.act({ kind: "click", ref: "e2" })).rejects.toThrow(
      "already submitted",
    );
    await expect(test.act(fill)).rejects.toThrow("already submitted");
  });

  it.each([
    new Error("Connection closed"),
    ...[
      [500, "action_unconfirmed"],
      [409, "navigation_changed"],
      [409, "dialog_dismissed"],
    ].map(
      ([status, code]) =>
        new PromotionBrowserHttpError(
          "/v1/tabs/page/action",
          Number(status),
          JSON.stringify({ error: "fixture", code, dispatched: true }),
        ),
    ),
    // Without a statement that nothing was sent, it may have been.
    new PromotionBrowserHttpError(
      "/v1/tabs/page/action",
      500,
      '{"error":"fixture","code":"internal"}',
    ),
    // The post went out; opening the created post failed afterwards.
    new PromotionBrowserHttpError(
      "/v1/tabs/page/navigate",
      500,
      '{"error":"fixture","code":"navigation_failed","dispatched":false}',
    ),
  ])(
    "keeps the run uncertain when a submit may have been sent: %s",
    async (failure) => {
      const test = await composer();
      const failed = vi.spyOn(test.journal, "mutationFailed");
      test.action.mockRejectedValueOnce(failure);
      await expect(test.act({ kind: "click", ref: "e2" })).rejects.toBe(
        failure,
      );
      expect(failed).toHaveBeenCalledOnce();
      await expect(test.act({ kind: "click", ref: "e2" })).rejects.toThrow(
        "already submitted",
      );
      expect(test.action).toHaveBeenCalledOnce();
    },
  );

  it("declares that posting leaves the page, and that choosing does not", async () => {
    const test = await composer();
    await test.act({ kind: "click", ref: "e1" });
    await test.act({ kind: "click", ref: "e2" });
    expect(test.action.mock.calls).toEqual([
      [{ kind: "click", ref: "e1" }],
      [{ kind: "click", ref: "e2", waitNav: true }],
    ]);
  });

  it("keeps a post uncertain when it opened a tab that nobody read", async () => {
    const test = await composer();
    const failed = vi.spyOn(test.journal, "mutationFailed");
    test.action.mockResolvedValueOnce({
      success: true,
      navigated: false,
      openedTabIds: ["popup"],
    });
    await test.act({ kind: "click", ref: "e2" });
    expect(failed).toHaveBeenCalledOnce();
  });

  it("refuses to submit the composer by filling a field", async () => {
    const test = await composer();
    await expect(
      test.act({ kind: "fill", ref: "e3", text: "Title", submit: true }),
    ).rejects.toThrow("Post button");
    expect(test.action).not.toHaveBeenCalled();
  });

  it("does not spend the submit on a disabled Post button", async () => {
    const test = await composer();
    test.controlState.mockResolvedValueOnce({
      rendered: true,
      enabled: false,
      onScreen: true,
    });
    await expect(test.act({ kind: "click", ref: "e2" })).rejects.toMatchObject({
      code: "control_not_interactable",
    });
    expect(await test.attempts()).toEqual([]);
    await test.act({ kind: "click", ref: "e2" });
    expect(await test.attempts()).toHaveLength(1);
  });

  it.each([
    [radio, "Enter"],
    [{ ...radio, tag: "textarea", type: null, inPicker: false }, "Enter"],
    [{ ...post, name: "Add", type: "submit", inPicker: true }, "Enter"],
    [{ ...post, name: "Save draft" }, "Enter"],
    [post, "Control+Enter"],
    [post, "a"],
  ])(
    "does not send a key that could submit elsewhere: %j %s",
    async (control, key) => {
      const test = await composer();
      test.focused.mockResolvedValue(control);
      await expect(test.act({ kind: "press", key })).rejects.toThrow(
        "Key not sent",
      );
      expect(test.action).not.toHaveBeenCalled();
    },
  );

  it("lets a preview choose flair but never fill or post", async () => {
    const test = await composer(true);
    await test.act({ kind: "click", ref: "e1" });
    await test.act({ kind: "press", key: "ArrowDown" });
    test.action.mockClear();
    test.focused.mockResolvedValue(post);
    for (const body of [
      { kind: "fill", ref: "e3", text: "Title" },
      { kind: "click", ref: "e2" },
      { kind: "press", key: "Enter" },
    ])
      await expect(test.act(body)).rejects.toThrow("Read-only");
    expect(test.action).not.toHaveBeenCalled();
  });
});
