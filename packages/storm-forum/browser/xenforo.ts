// The parts of XenForo 2.3's global API these scripts use. XenForo's core
// script defines XF before deferred modules run; a page without it fails
// loudly at the first XF reference.
type ClickHandlers = Record<string, { menu?: HTMLElement | null } | undefined>;

export type XenForo = {
  Event: { extend: (name: string, extension: object) => void };
  DataStore: {
    get: (element: Element, key: "xf-click-handlers") => ClickHandlers | null;
  };
  layoutChange: () => void;
  trigger: (element: Element, event: string) => void;
};

declare global {
  const XF: XenForo;
}
