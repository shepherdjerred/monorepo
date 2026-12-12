// First-party `/t.js` attaches `window.sjAnalytics`, unless DNT, GPC, or a
// blocker stopped it; every call tolerates its absence.
declare global {
  interface Window {
    sjAnalytics?: { capture: (event: string, properties?: object) => void };
  }
}

type Edition = "java" | "bedrock";

function isEdition(value: string | undefined): value is Edition {
  return value === "java" || value === "bedrock";
}

const FLASH_MS = 1800;

function required<T extends Element>(
  root: ParentNode,
  selector: string,
  type: new () => T,
): T {
  const element = root.querySelector(selector);
  if (!(element instanceof type))
    throw new Error(`Address card is missing ${selector}`);
  return element;
}

const connect = required(document, ".connect", HTMLElement);
const copyButton = required(
  connect,
  "button[data-copy-address]",
  HTMLButtonElement,
);

const choices = [
  ...connect.querySelectorAll<HTMLButtonElement>("[data-edition-choice]"),
];
const panels = [
  ...connect.querySelectorAll<HTMLElement>("[data-edition-panel]"),
];

function addressNode(edition: Edition): HTMLElement {
  return required(
    connect,
    `[data-edition-panel="${edition}"] .address`,
    HTMLElement,
  );
}

function addressFor(edition: Edition): string {
  const address = addressNode(edition).textContent.trim();
  if (address === "") throw new Error(`No ${edition} address on the card`);
  return address;
}

/** Leaves the address selected so a visitor can copy it by hand. */
function selectAddress(edition: Edition) {
  const selection = window.getSelection();
  if (selection === null) return;
  const range = document.createRange();
  range.selectNodeContents(addressNode(edition));
  selection.removeAllRanges();
  selection.addRange(range);
}

function select(edition: Edition) {
  connect.dataset["edition"] = edition;
  for (const choice of choices)
    choice.setAttribute(
      "aria-pressed",
      String(choice.dataset["editionChoice"] === edition),
    );
  for (const panel of panels)
    panel.hidden = panel.dataset["editionPanel"] !== edition;
}

for (const choice of choices) {
  const edition = choice.dataset["editionChoice"];
  if (!isEdition(edition))
    throw new Error(`Unknown edition: ${String(edition)}`);
  choice.addEventListener("click", () => {
    select(edition);
    window.sjAnalytics?.capture("storm_edition_selected", { edition });
  });
}

// The about page exposes both addresses when JavaScript is unavailable.
// Phones and tablets can only run Bedrock, so open there for them.
select(
  /Android|iPhone|iPad|iPod/u.test(navigator.userAgent) ? "bedrock" : "java",
);
const editionControls = connect.querySelector<HTMLElement>(
  "[data-edition-controls]",
);
if (editionControls !== null) editionControls.hidden = false;

const label = copyButton.textContent;
let reset: ReturnType<typeof setTimeout> | undefined;
function flash(text: string, state: string) {
  copyButton.textContent = text;
  copyButton.dataset["state"] = state;
  clearTimeout(reset);
  reset = setTimeout(() => {
    copyButton.textContent = label;
    delete copyButton.dataset["state"];
  }, FLASH_MS);
}

copyButton.addEventListener("click", () => {
  const edition = connect.dataset["edition"];
  if (!isEdition(edition))
    throw new Error(`Unknown edition: ${String(edition)}`);
  // Older Safari and insecure contexts have no async clipboard at all.
  const failed = () => {
    selectAddress(edition);
    flash("select it", "failed");
  };
  if (!("clipboard" in navigator)) {
    failed();
    return;
  }
  navigator.clipboard.writeText(addressFor(edition)).then(
    () => {
      flash("copied!", "copied");
      window.sjAnalytics?.capture("storm_server_address_copied", {
        edition,
        field: "address",
      });
      document.dispatchEvent(
        new CustomEvent("storm:server-address-copied", {
          detail: { edition, field: "address" },
        }),
      );
    },
    // Clipboard access can be denied; select the address for a manual copy.
    failed,
  );
});

for (const link of document.querySelectorAll<HTMLAnchorElement>(
  "a[data-track]",
)) {
  const { track, placement, surface } = link.dataset;
  const inviteCode = link.href.startsWith("https://discord.gg/")
    ? link.href.slice("https://discord.gg/".length).split(/[/?#]/)[0]
    : undefined;
  link.addEventListener("click", () => {
    if (track === "discord") {
      window.sjAnalytics?.capture("storm_discord_clicked", {
        placement,
        ...(surface === undefined ? {} : { surface }),
        ...(inviteCode === undefined || inviteCode === ""
          ? {}
          : { code: inviteCode }),
      });
      document.dispatchEvent(new CustomEvent("storm:discord-clicked"));
    } else if (track === "docs") {
      window.sjAnalytics?.capture("storm_docs_clicked", { placement });
    } else if (track === "console") {
      window.sjAnalytics?.capture("storm_console_steps_clicked", { placement });
    } else if (track === "section") {
      window.sjAnalytics?.capture("storm_join_steps_clicked", { placement });
    } else {
      throw new Error(`Unknown tracked link: ${String(track)}`);
    }
  });
}

export {};
