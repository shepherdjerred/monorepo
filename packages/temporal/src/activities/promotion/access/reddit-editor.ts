import { Marked } from "marked";
import { z } from "zod/v4";

type Page = { evaluate: (expression: string) => Promise<unknown> };

const EDITOR = `const editor = document.querySelector('shreddit-composer [contenteditable="true"][name="body"]');
  if (!editor) throw new Error('Reddit post body editor is absent');`;

const WrittenBodySchema = z.object({ text: z.string(), complete: z.boolean() });

/** Reddit's editor listens for selection changes, so this runs before a paste. */
const selectBodyScript = `(() => {
  ${EDITOR}
  editor.focus();
  const range = document.createRange();
  range.selectNodeContents(editor);
  const selection = getSelection();
  selection.removeAllRanges();
  selection.addRange(range);
  return true;
})()`;

function pasteBodyScript(markdown: string, html: string): string {
  return `(() => {
  ${EDITOR}
  const data = new DataTransfer();
  data.setData('text/plain', ${JSON.stringify(markdown)});
  data.setData('text/html', ${JSON.stringify(html)});
  editor.dispatchEvent(new ClipboardEvent('paste', {
    clipboardData: data, bubbles: true, cancelable: true, composed: true,
  }));
  return true;
})()`;
}

function readBodyScript(html: string): string {
  return `(() => {
  ${EDITOR}
  const letters = (text) => (text ?? '').replace(/\\s+/g, '');
  const expected = new DOMParser().parseFromString(${JSON.stringify(html)}, 'text/html').body;
  return {
    text: editor.innerText,
    complete: letters(editor.textContent) === letters(expected.textContent),
  };
})()`;
}

/**
 * Replaces the post body through a paste. Reddit's editor keeps its own model
 * of the text, and it ignores text that a fill writes into the page.
 */
export async function writeRedditPostBody(
  page: Page,
  markdown: string,
  settle: () => Promise<void> = () => Bun.sleep(700),
): Promise<{ text: string }> {
  const html = new Marked({ gfm: true }).parse(markdown, { async: false });
  await page.evaluate(selectBodyScript);
  await settle();
  await page.evaluate(pasteBodyScript(markdown, html));
  await settle();
  const written = WrittenBodySchema.parse(
    await page.evaluate(readBodyScript(html)),
  );
  if (!written.complete)
    throw new Error(
      "Reddit's editor does not show the complete body. Nothing was posted; fill the body again.",
    );
  return { text: written.text };
}
