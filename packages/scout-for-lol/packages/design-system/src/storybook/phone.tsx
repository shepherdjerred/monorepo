import type { Decorator } from "@storybook/react-vite";

/**
 * A 390px phone's content column (16px gutters). The pieces that reflow by
 * container query do so here; `parameters.viewport` covers the media queries.
 */
export const phoneFrame: Decorator = (story) => (
  <div style={{ width: "358px" }}>{story()}</div>
);
