// Deliberate violation of components-do-not-depend-on-the-page-tree.
import "#src/layouts/Layout.astro";

export const illegalComponentsImportsAPage = true;
