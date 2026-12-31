/** Vite inlines these files as text, and so do Vitest and the sites' builds. */
declare module "*.html?raw" {
  const text: string;
  export default text;
}
