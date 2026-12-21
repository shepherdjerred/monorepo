import type { CSSProperties, ReactElement } from "react";
import {
  CONTACT_SHEET_HEIGHT,
  CONTACT_SHEET_WIDTH,
  PALETTES,
  PHOTO_SOURCES,
  PIN_HEIGHT,
  PIN_WIDTH,
  SERVER_CONNECTION,
  type Palette,
  type PhotoName,
  type PhotoSlot,
  type PinSpec,
  type TextLine,
} from "./friendly-pins.ts";

export type LoadedPhotos = Record<PhotoName, string>;

const CARD_SURFACE = "#FFFEFA";

function croppedImageStyle(
  slot: PhotoSlot,
  containerWidth: number,
  containerHeight: number,
): CSSProperties {
  if (slot.crop === undefined) {
    return {
      width: containerWidth,
      height: containerHeight,
      objectFit: "cover",
    };
  }
  const source = PHOTO_SOURCES[slot.photo];
  const [sx, sy, sw, sh] = slot.crop;
  const scale = Math.max(containerWidth / sw, containerHeight / sh);
  const imgWidth = source.width * scale;
  const imgHeight = source.height * scale;
  const left = containerWidth / 2 - (sx + sw / 2) * scale;
  const top = containerHeight / 2 - (sy + sh / 2) * scale;
  return {
    position: "absolute",
    left,
    top,
    width: imgWidth,
    height: imgHeight,
    maxWidth: "none",
  };
}

function PhotoFrame({
  slot,
  photos,
  outerWidth,
  outerHeight,
}: {
  slot: PhotoSlot;
  photos: LoadedPhotos;
  outerWidth: number;
  outerHeight: number;
}): ReactElement {
  const padding = 16;
  const innerWidth = outerWidth - padding * 2;
  const innerHeight = outerHeight - padding * 2;

  return (
    <div
      style={{
        display: "flex",
        boxSizing: "border-box",
        width: outerWidth,
        height: outerHeight,
        backgroundColor: CARD_SURFACE,
        borderRadius: 40,
        padding,
      }}
    >
      <div
        style={{
          display: "flex",
          position: "relative",
          width: innerWidth,
          height: innerHeight,
          borderRadius: 28,
          overflow: "hidden",
        }}
      >
        <img
          src={photos[slot.photo]}
          alt={slot.photo}
          style={croppedImageStyle(slot, innerWidth, innerHeight)}
        />
      </div>
    </div>
  );
}

function HeadlineStack({
  lines,
  color,
}: {
  lines: readonly TextLine[];
  color: string;
}): ReactElement {
  return (
    <div style={{ display: "flex", flexDirection: "column" }}>
      {lines.map((line) => {
        const isItalic = line.variant === "serif-italic";
        const isDisplay = line.variant === "display";
        return (
          <div
            key={`${line.variant}-${line.text}`}
            style={{
              display: "flex",
              fontFamily: isItalic ? "Lora" : "Outfit",
              fontWeight: isDisplay ? 700 : 400,
              fontStyle: isItalic ? "italic" : "normal",
              fontSize: line.size,
              lineHeight: isItalic ? 1.1 : isDisplay ? 1.04 : 1.2,
              color,
              marginTop: line.marginTop ?? 0,
            }}
          >
            {line.text}
          </div>
        );
      })}
    </div>
  );
}

function PillBadge({
  label,
  palette,
}: {
  label: string;
  palette: Palette;
}): ReactElement {
  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        alignSelf: "flex-start",
        height: 62,
        paddingLeft: 24,
        paddingRight: 24,
        borderRadius: 31,
        backgroundColor: palette.badge,
        color: palette.ink,
        fontFamily: "Outfit",
        fontWeight: 400,
        fontSize: 29,
      }}
    >
      {label}
    </div>
  );
}

function ConnectionCard({ palette }: { palette: Palette }): ReactElement {
  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        justifyContent: "space-between",
        boxSizing: "border-box",
        width: 904,
        height: 450,
        marginLeft: 48,
        backgroundColor: CARD_SURFACE,
        borderRadius: 32,
        border: `1.5px solid ${palette.stroke}`,
        paddingTop: 28,
        paddingRight: 32,
        paddingBottom: 28,
        paddingLeft: 32,
        color: palette.ink,
        fontFamily: "Outfit",
      }}
    >
      <div style={{ display: "flex", flexDirection: "column" }}>
        <div
          style={{
            display: "flex",
            fontSize: 34,
            fontWeight: 400,
            lineHeight: 1.1,
          }}
        >
          Java
        </div>
        <div
          style={{
            display: "flex",
            fontSize: 124,
            fontWeight: 700,
            lineHeight: 0.94,
            marginTop: 6,
          }}
        >
          {SERVER_CONNECTION.javaHost}
        </div>
      </div>
      <div
        style={{
          display: "flex",
          flexShrink: 0,
          width: 840,
          height: 2,
          backgroundColor: palette.stroke,
        }}
      />
      <div style={{ display: "flex", flexDirection: "column" }}>
        <div
          style={{
            display: "flex",
            fontSize: 34,
            fontWeight: 400,
            lineHeight: 1.1,
          }}
        >
          Bedrock
        </div>
        <div
          style={{
            display: "flex",
            fontSize: 98,
            fontWeight: 700,
            lineHeight: 0.98,
            marginTop: 6,
          }}
        >
          {SERVER_CONNECTION.bedrockHost}
        </div>
        <div
          style={{
            display: "flex",
            fontSize: 48,
            fontWeight: 400,
            lineHeight: 1.1,
            marginTop: 10,
          }}
        >
          {`Port: ${SERVER_CONNECTION.bedrockPort}`}
        </div>
      </div>
    </div>
  );
}

export function PinCard({
  spec,
  photos,
}: {
  spec: PinSpec;
  photos: LoadedPhotos;
}): ReactElement {
  const palette = PALETTES[spec.palette];
  const { layout } = spec;

  if (layout.kind === "photo-top") {
    return (
      <div
        style={{
          display: "flex",
          flexDirection: "column",
          boxSizing: "border-box",
          width: PIN_WIDTH,
          height: PIN_HEIGHT,
          backgroundColor: palette.bg,
          fontFamily: "Outfit",
        }}
      >
        <div
          style={{
            display: "flex",
            marginTop: 48,
            marginLeft: 48,
          }}
        >
          <PhotoFrame
            slot={layout.photo}
            photos={photos}
            outerWidth={904}
            outerHeight={482}
          />
        </div>
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            boxSizing: "border-box",
            height: 472,
            paddingTop: 42,
            paddingLeft: 64,
            paddingRight: 64,
          }}
        >
          <div
            style={{
              display: "flex",
              fontSize: 32,
              fontWeight: 400,
              color: palette.ink,
            }}
          >
            {layout.kicker}
          </div>
          <HeadlineStack lines={layout.lines} color={palette.ink} />
        </div>
        <ConnectionCard palette={palette} />
      </div>
    );
  }

  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        boxSizing: "border-box",
        width: PIN_WIDTH,
        height: PIN_HEIGHT,
        backgroundColor: palette.bg,
        fontFamily: "Outfit",
      }}
    >
      <div
        style={{
          display: "flex",
          flexDirection: "column",
          boxSizing: "border-box",
          height: 492,
          paddingTop: 54,
          paddingLeft: 64,
          paddingRight: 64,
        }}
      >
        <PillBadge label={layout.badge} palette={palette} />
        <HeadlineStack lines={layout.lines} color={palette.ink} />
      </div>

      {layout.kind === "badge-single" ? (
        <div style={{ display: "flex", marginLeft: 48, marginBottom: 34 }}>
          <PhotoFrame
            slot={layout.photo}
            photos={photos}
            outerWidth={904}
            outerHeight={476}
          />
        </div>
      ) : (
        <div
          style={{
            display: "flex",
            flexDirection: "row",
            gap: 16,
            marginLeft: 48,
            marginBottom: 34,
          }}
        >
          <PhotoFrame
            slot={layout.photos[0]}
            photos={photos}
            outerWidth={444}
            outerHeight={476}
          />
          <PhotoFrame
            slot={layout.photos[1]}
            photos={photos}
            outerWidth={444}
            outerHeight={476}
          />
        </div>
      )}

      <ConnectionCard palette={palette} />
    </div>
  );
}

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
