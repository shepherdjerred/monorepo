import type { ReactElement } from "react";
import { CONTACT_SHEET_HEIGHT, CONTACT_SHEET_WIDTH } from "./pin-schema.ts";

export type ContactSheetItem = {
  readonly id: string;
  readonly label: string;
  readonly dataUrl: string;
};

export function ContactSheet({
  items,
}: {
  items: readonly ContactSheetItem[];
}): ReactElement {
  const rows: ContactSheetItem[][] = [];
  for (let i = 0; i < items.length; i += 5) {
    rows.push(items.slice(i, i + 5));
  }

  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        boxSizing: "border-box",
        width: CONTACT_SHEET_WIDTH,
        height: CONTACT_SHEET_HEIGHT,
        backgroundColor: "#F2F1EB",
        paddingTop: 18,
        paddingLeft: 28,
        paddingRight: 28,
        fontFamily: "Outfit",
        color: "#465043",
      }}
    >
      <div style={{ display: "flex", fontSize: 19, fontWeight: 400 }}>
        {`minecraft smp · ${String(items.length)} friendly designs`}
      </div>
      <div
        style={{
          display: "flex",
          flexDirection: "column",
          marginTop: 18,
          gap: 32,
        }}
      >
        {rows.map((row, rowIndex) => (
          <div
            key={`row-${String(rowIndex)}`}
            style={{ display: "flex", flexDirection: "row", gap: 28 }}
          >
            {row.map((item) => (
              <div
                key={item.id}
                style={{
                  display: "flex",
                  flexDirection: "column",
                  width: 300,
                }}
              >
                <img
                  src={item.dataUrl}
                  alt={item.label}
                  width={300}
                  height={450}
                />
                <div
                  style={{
                    display: "flex",
                    fontSize: 16,
                    fontWeight: 400,
                    marginTop: 18,
                  }}
                >
                  {`${item.id} / ${item.label}`}
                </div>
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}
