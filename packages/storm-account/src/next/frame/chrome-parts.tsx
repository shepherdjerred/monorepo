import { useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { Session } from "#account/web/trpc.ts";
import { requireElement } from "./start-page.ts";

/** Fills the sidebar, which phones show in the menu instead. */
export function Sidebar({ children }: { readonly children: ReactNode }) {
  const [host] = useState(() => requireElement(".stormSiteSidebar"));
  return createPortal(children, host);
}

export function SidebarBlock({
  title,
  children,
}: {
  readonly title: string;
  readonly children: ReactNode;
}) {
  return (
    <section className="stormSiteBlock">
      <h2 className="stormSiteBlockHeader">{title}</h2>
      {children}
    </section>
  );
}

/** Names who is signed in, in the header. */
export function HeaderAccount({ name }: { readonly name: string }) {
  const [host] = useState(() => requireElement("[data-storm-account]"));
  return createPortal(<a href="/settings">{name}</a>, host);
}

/** Floodgate gives Bedrock players IDs that start with zeros. */
function editionOf(playerId: string): string {
  return playerId.startsWith("00000000-0000-0000-")
    ? "Minecraft Bedrock"
    : "Minecraft Java";
}

/** The parts of the page around the content that name the player. */
export function SignedInBlock({ session }: { readonly session: Session }) {
  return (
    <SidebarBlock title="Signed in">
      <div className="stormSiteSidebarContent">
        <p className="accountPlayer">
          {session.playerName ?? "Minecraft player"}
        </p>
        <p>{editionOf(session.playerId)}</p>
        <div className="accountLinks">
          <a href={`https://stats.ts-mc.net/player/${session.playerId}`}>
            My stats
          </a>
          <form method="post" action="/logout">
            <button type="submit" className="accountLinkButton">
              Sign out
            </button>
          </form>
        </div>
      </div>
    </SidebarBlock>
  );
}
