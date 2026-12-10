import React from "react";
import type { ReactNode } from "react";
import type { RenderFunctionInput } from "astro-opengraph-images/types.js";

const h = React.createElement;

export function ogTemplate({
  title,
  description,
}: RenderFunctionInput): ReactNode {
  const cleanTitle =
    title.replace(/\s*\|\s*Glitter Boys$/u, "").trim() || "Glitter Boys";
  const trimmedDescription =
    typeof description === "string" ? description.trim() : "";
  const showDescription =
    trimmedDescription.length > 0 &&
    trimmedDescription !== cleanTitle &&
    trimmedDescription !== `${cleanTitle}.`;

  const titleFontSize =
    cleanTitle.length > 36 ? 56 : cleanTitle.length > 22 ? 68 : 84;

  return h(
    "div",
    {
      style: {
        width: "100%",
        height: "100%",
        display: "flex",
        flexDirection: "column",
        justifyContent: "space-between",
        padding: "56px 68px",
        position: "relative",
        boxSizing: "border-box",
        backgroundImage:
          "linear-gradient(135deg, #3a1d6e 0%, #241046 48%, #120726 100%)",
        color: "#f8edf5",
        fontFamily: "Atkinson Hyperlegible",
      },
    },
    h("div", {
      style: {
        position: "absolute",
        top: "0px",
        left: "0px",
        width: "1200px",
        height: "8px",
        backgroundImage: "linear-gradient(90deg, #ff9ed8 0%, #d4b3ff 100%)",
      },
    }),
    h(
      "div",
      {
        style: {
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
        },
      },
      h(
        "div",
        {
          style: {
            display: "flex",
            alignItems: "center",
            gap: "12px",
            padding: "10px 22px",
            borderRadius: "999px",
            border: "2px solid rgba(255, 158, 216, 0.45)",
            backgroundColor: "rgba(255, 158, 216, 0.12)",
          },
        },
        h("div", {
          style: {
            width: "10px",
            height: "10px",
            borderRadius: "999px",
            backgroundColor: "#ff9ed8",
          },
        }),
        h(
          "span",
          {
            style: {
              fontFamily: "Luckiest Guy",
              fontSize: "24px",
              letterSpacing: "0.06em",
              color: "#ff9ed8",
            },
          },
          "GLITTER BOYS",
        ),
      ),
      h(
        "span",
        {
          style: {
            fontSize: "22px",
            color: "#d4b3ff",
            letterSpacing: "0.02em",
          },
        },
        "glitter-boys.com",
      ),
    ),
    h(
      "div",
      {
        style: {
          display: "flex",
          flexDirection: "column",
          gap: "24px",
          maxWidth: "1040px",
        },
      },
      h(
        "div",
        {
          style: {
            fontFamily: "Luckiest Guy",
            fontSize: `${String(titleFontSize)}px`,
            lineHeight: 1.08,
            letterSpacing: "0.02em",
            color: "#f8edf5",
          },
        },
        cleanTitle,
      ),
      showDescription
        ? h(
            "div",
            {
              style: {
                fontSize: "30px",
                lineHeight: 1.4,
                color: "#d4b3ff",
                maxWidth: "920px",
              },
            },
            trimmedDescription,
          )
        : null,
    ),
    h(
      "div",
      {
        style: {
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          borderTop: "1px solid rgba(212, 179, 255, 0.25)",
          paddingTop: "24px",
        },
      },
      h(
        "div",
        { style: { display: "flex", alignItems: "center", gap: "10px" } },
        h("div", {
          style: {
            width: "48px",
            height: "4px",
            borderRadius: "999px",
            backgroundColor: "#ff9ed8",
          },
        }),
        h("div", {
          style: {
            width: "24px",
            height: "4px",
            borderRadius: "999px",
            backgroundColor: "#d4b3ff",
          },
        }),
      ),
      h(
        "span",
        {
          style: {
            fontSize: "20px",
            color: "rgba(248, 237, 245, 0.72)",
          },
        },
        "glitter-boys.com",
      ),
    ),
  );
}
