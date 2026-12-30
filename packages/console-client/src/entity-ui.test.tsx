import { APP_HOSTS } from "@shepherdjerred/ops-model/tool-links.ts";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  EntityChip,
  EntityPicker,
  MentionTextarea,
  RichText,
  applyMentionSelection,
  findActiveMention,
  type EntityOption,
} from "./index.ts";
import { renderWithRouter } from "./testing.tsx";

describe("EntityChip", () => {
  it("renders canonical entity refs with ops-model URLs and severity tokens", () => {
    const issueHtml = renderToStaticMarkup(<EntityChip refId="AI-123" />);
    expect(issueHtml).toContain(`href="${APP_HOSTS.tracker}/issues/AI-123"`);
    expect(issueHtml).toContain('data-sev="info"');
    expect(issueHtml).toContain('data-entity-kind="tracker-issue"');
    expect(issueHtml).toContain('target="_blank"');
    expect(issueHtml).toContain(">AI-123");

    const incidentHtml = renderToStaticMarkup(<EntityChip refId="INC-45" />);
    expect(incidentHtml).toContain(`href="${APP_HOSTS.hub}/incidents/INC-45"`);
    expect(incidentHtml).toContain('data-sev="error"');
    expect(incidentHtml).toContain('data-entity-kind="incident"');

    const prHtml = renderToStaticMarkup(<EntityChip refId="PR #6923" />);
    expect(prHtml).toContain(
      'href="https://github.com/shepherdjerred/monorepo/pull/6923"',
    );
    expect(prHtml).toContain('data-sev="ok"');
    expect(prHtml).toContain("PR #6923");
  });

  it("uses in-app RouterLink when currentApp matches the target app", () => {
    const html = renderWithRouter(
      <EntityChip refId="AI-123" currentApp="tracker" />,
      { url: "/issues" },
    );
    expect(html).toContain('href="/issues/AI-123"');
    expect(html).not.toContain('target="_blank"');
  });

  it("renders a non-interactive badge for unknown prefixes or interactive=false", () => {
    const unknown = renderToStaticMarkup(<EntityChip refId="EXP-7" />);
    expect(unknown).toContain("<span");
    expect(unknown).not.toContain("<a");
    expect(unknown).toContain('data-sev="unknown"');
    expect(unknown).toContain("EXP-7");

    const inert = renderToStaticMarkup(
      <EntityChip refId="SEC-12" interactive={false} showKind />,
    );
    expect(inert).toContain("<span");
    expect(inert).not.toContain("<a");
    expect(inert).toContain('data-sev="warning"');
    expect(inert).toContain("Security SEC-12");
  });
});

describe("RichText", () => {
  it("parses inline entity refs into EntityChip links and escapes surrounding text", () => {
    const html = renderWithRouter(
      <RichText
        text="Fix AI-42 after INC-7 (<script>alert(1)</script>) in PR #101"
        currentApp="tracker"
      />,
    );
    expect(html).toContain('href="/issues/AI-42"');
    expect(html).toContain(`href="${APP_HOSTS.hub}/incidents/INC-7"`);
    expect(html).toContain(
      'href="https://github.com/shepherdjerred/monorepo/pull/101"',
    );
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
  });

  it("leaves non-item refs as plain text unless linkAll is set", () => {
    const defaultHtml = renderToStaticMarkup(
      <RichText text="Batch MB-1050 landed AI-9" />,
    );
    expect(defaultHtml).toContain("Batch MB-1050 landed ");
    expect(defaultHtml).not.toContain("/merge");
    expect(defaultHtml).toContain(`href="${APP_HOSTS.tracker}/issues/AI-9"`);

    const allHtml = renderToStaticMarkup(
      <RichText text="Batch MB-1050" linkAll />,
    );
    expect(allHtml).toContain(`href="${APP_HOSTS.hub}/merge"`);
  });

  it("passes plain text through unchanged when there are no refs", () => {
    expect(renderToStaticMarkup(<RichText text="No refs here" />)).toBe(
      "<span>No refs here</span>",
    );
  });
});

describe("EntityPicker", () => {
  it("renders inline search input and listbox when no trigger is passed", () => {
    const search = vi.fn<() => readonly EntityOption[]>(() => [
      { id: "AI-123", title: "Fix mention popup", detail: "Open" },
    ]);
    const onSelect = vi.fn();
    const html = renderToStaticMarkup(
      <EntityPicker
        search={search}
        onSelect={onSelect}
        label="Link entity"
        placeholder="Find entity…"
      />,
    );
    expect(html).toContain('aria-label="Link entity"');
    expect(html).toContain('placeholder="Find entity…"');
    expect(html).toContain('role="listbox"');
  });
});

describe("MentionTextarea helpers", () => {
  it("detects known entity prefixes at the caret and respects word boundaries", () => {
    expect(findActiveMention("See AI-", 7)).toEqual({
      prefix: "AI",
      query: "AI-",
      start: 4,
      end: 7,
    });
    expect(findActiveMention("Blocked by (inc-45", 18)).toEqual({
      prefix: "INC",
      query: "INC-45",
      start: 12,
      end: 18,
    });
    expect(findActiveMention("Track EXP-7", 11)).toEqual({
      prefix: "EXP",
      query: "EXP-7",
      start: 6,
      end: 11,
    });
    expect(findActiveMention("Error ERR-12", 12)).toEqual({
      prefix: "ERR",
      query: "ERR-12",
      start: 6,
      end: 12,
    });
    expect(findActiveMention("Batch MB-1050", 13)).toEqual({
      prefix: "MB",
      query: "MB-1050",
      start: 6,
      end: 13,
    });
    // Unknown prefix or mid-word token does not trigger.
    expect(findActiveMention("SHA-256", 7)).toBeNull();
    expect(findActiveMention("fooAI-12", 8)).toBeNull();
    expect(findActiveMention("AI-12 done", 10)).toBeNull();
  });

  it("applies selected entity ref cleanly with spacing", () => {
    const mention = findActiveMention("See AI-1", 8);
    expect(mention).not.toBeNull();
    if (mention === null) return;
    expect(applyMentionSelection("See AI-1", mention, "AI-123")).toEqual({
      value: "See AI-123 ",
      caret: 11,
    });

    const beforePunct = findActiveMention("(INC-4).", 6);
    expect(beforePunct).not.toBeNull();
    if (beforePunct === null) return;
    expect(applyMentionSelection("(INC-4).", beforePunct, "INC-45")).toEqual({
      value: "(INC-45).",
      caret: 7,
    });
  });

  it("renders a bare textarea without wrapper elements when closed", () => {
    const html = renderToStaticMarkup(
      <MentionTextarea
        value="Hello"
        aria-label="Composer"
        placeholder="Write here"
      />,
    );
    expect(html).toBe(
      '<textarea aria-label="Composer" placeholder="Write here">Hello</textarea>',
    );
  });
});
