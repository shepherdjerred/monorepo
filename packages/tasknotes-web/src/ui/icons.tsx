const ICONS = {
  plus: "M12 5v14M5 12h14",
  tray: "M4 10h16v7a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2zM3 10l2.2-5h13.6L21 10",
  star: "M12 3.6l2.1 4.4 4.8.7-3.5 3.4.8 4.8L12 14.7 7.8 17l.8-4.8L5.1 8.7l4.8-.7z",
  calendar:
    "M7 3.5v3M17 3.5v3M4.5 9h15M6.5 5h11a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2h-11a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z",
  check:
    "M12 20.5a8.5 8.5 0 1 0 0-17 8.5 8.5 0 0 0 0 17zM8.2 12.2l2.4 2.4 5.2-5.4",
  tag: "M4.5 12.2 12 4.7h6.2v6.2l-7.5 7.5a1.6 1.6 0 0 1-2.3 0l-3.9-3.9a1.6 1.6 0 0 1 0-2.3zM16.2 8h.01",
  grid: "M5 5h5.5v5.5H5zM13.5 5H19v5.5h-5.5zM5 13.5h5.5V19H5zM13.5 13.5H19V19h-5.5z",
  search: "M11 18a6.5 6.5 0 1 1 0-13 6.5 6.5 0 0 1 0 13zM16.2 16.2 20.5 20.5",
  sync: "M19.5 12a7.5 7.5 0 0 1-12.8 5.3M4.5 12A7.5 7.5 0 0 1 17.3 6.7M4.5 4.8v4.2h4.2M19.5 19.2v-4.2h-4.2",
  "arrow-right": "M5 12h14m-6-6 6 6-6 6",
  "chevron-left": "m15 6-6 6 6 6",
  "chevron-right": "m9 6 6 6-6 6",
  "chevron-down": "m6 9 6 6 6-6",
  "chevron-up": "m18 15-6-6-6 6",
  clock: "M12 20.5a8.5 8.5 0 1 0 0-17 8.5 8.5 0 0 0 0 17Zm0-13V12l3 2",
  folder:
    "M4 8V6.5A1.5 1.5 0 0 1 5.5 5H10l2 2h6.5A1.5 1.5 0 0 1 20 8.5v9A1.5 1.5 0 0 1 18.5 19h-13A1.5 1.5 0 0 1 4 17.5z",
  hash: "M9.5 4 7.5 20M16.5 4l-2 16M4 9h16M3.5 15h16",
  filter: "M4 6h16l-6 7v4l-4 2v-6z",
  subtasks: "M5 5h4v4H5zM15 15h4v4h-4zM7 9v8h8M13 7h6",
  repeat:
    "M17 2l4 4-4 4m4-4H7a4 4 0 0 0-4 4m4 12-4-4 4-4m-4 4h14a4 4 0 0 0 4-4",
  waveform: "M4 10v4M8 7v10M12 4v16M16 7v10M20 10v4",
  close: "M6 6l12 12M18 6 6 18",
  flag: "M5 4v16M5 5h11l-2.5 4.5L16 14H5",
  comment:
    "M5 6.5A2.5 2.5 0 0 1 7.5 4h9A2.5 2.5 0 0 1 19 6.5v7a2.5 2.5 0 0 1-2.5 2.5H10l-4 3.5V16H7.5A2.5 2.5 0 0 1 5 13.5z",
  sliders:
    "M4 7h10M18 7h2M14 5v4M4 12h4M12 12h8M8 10v4M4 17h12M20 17h0M16 15v4",
  more: "M6 12h.01M12 12h.01M18 12h.01",
  edit: "M4 20h4l10.5-10.5a2.1 2.1 0 0 0-3-3L5 17v3ZM13.5 6.5l4 4",
  "panel-left":
    "M4 6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2zM9 4v16",
  settings:
    "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z",
  board:
    "M4 5.5A1.5 1.5 0 0 1 5.5 4h3A1.5 1.5 0 0 1 10 5.5v13A1.5 1.5 0 0 1 8.5 20h-3A1.5 1.5 0 0 1 4 18.5zM14 5.5A1.5 1.5 0 0 1 15.5 4h3A1.5 1.5 0 0 1 20 5.5v8a1.5 1.5 0 0 1-1.5 1.5h-3A1.5 1.5 0 0 1 14 13.5z",
  trash:
    "M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2",
  keyboard:
    "M3 7a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM7 10h.01M11 10h.01M15 10h.01M7 14h10",
  "arrow-up": "M12 19V5m-6 6 6-6 6 6",
  "arrow-down": "M12 5v14m6-6-6 6-6-6",
  list: "M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01",
} as const;

export type IconName = keyof typeof ICONS | "plus-circle";

export function FacetMark() {
  return (
    <svg className="facet-mark" viewBox="0 0 100 100" aria-hidden="true">
      <path
        className="facet-mark-body"
        d="M50 8 L86 30 L74 84 L26 84 L14 30 Z"
      />
      <path className="facet-mark-facet" d="M50 8 L86 30 L50 46 Z" />
      <path className="facet-mark-check" d="M34 54 L46 66 L70 38" />
    </svg>
  );
}

export function TodayCalendarIcon(props: { day: string }) {
  return (
    <svg
      className="icon icon-today-calendar"
      viewBox="0 0 24 24"
      aria-hidden="true"
    >
      <rect
        x="3.5"
        y="4.5"
        width="17"
        height="16"
        rx="2.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.75"
      />
      <path d="M3.5 9h17" />
      <text
        x="12"
        y="17.2"
        textAnchor="middle"
        fontSize="8.8"
        fontWeight="700"
        fill="currentColor"
        stroke="none"
      >
        {props.day}
      </text>
    </svg>
  );
}

export function Icon(props: { name: IconName }) {
  if (props.name === "plus-circle") {
    return (
      <svg
        className="icon icon-plus-circle"
        viewBox="0 0 24 24"
        aria-hidden="true"
      >
        <circle cx="12" cy="12" r="9" />
        <path d="M12 8v8M8 12h8" />
      </svg>
    );
  }
  return (
    <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
      <path d={ICONS[props.name]} />
    </svg>
  );
}
