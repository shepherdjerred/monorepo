/**
 * Puts a site's rendered page HTML in the test document, with its first
 * colours, in one mode. Scripts set through innerHTML don't run, so this adds
 * only markup.
 */
export function mountPageShell(
  pageHtml: string,
  options: { readonly palette: string; readonly mode: "light" | "dark" },
): void {
  const shell = new DOMParser().parseFromString(pageHtml, "text/html");
  const html = document.documentElement;
  Object.assign(html.dataset, shell.documentElement.dataset);
  html.lang = "en";
  html.style.colorScheme = options.mode;
  document.title = shell.title;
  document.head.querySelector("style[data-palette]")?.remove();
  const palette = document.createElement("style");
  palette.dataset["palette"] = "";
  palette.textContent = options.palette;
  document.head.append(palette);
  document.body.innerHTML = shell.body.innerHTML;
}
