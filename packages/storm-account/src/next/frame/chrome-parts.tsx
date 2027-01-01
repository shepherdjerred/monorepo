import { useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { Session } from "#account/web/trpc.ts";
import { browser } from "./browser.ts";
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

/** Says who is signed in. Someone who only used Discord has no player. */
export function SignedInBlock({
  name,
  detail,
  playerId = null,
}: {
  readonly name: string;
  readonly detail: string;
  readonly playerId?: string | null;
}) {
  return (
    <SidebarBlock title="Signed in">
      <div className="stormSiteSidebarContent">
        <p className="accountPlayer">{name}</p>
        <p>{detail}</p>
        <div className="accountLinks">
          {playerId === null ? null : (
            <a href={`https://stats.ts-mc.net/player/${playerId}`}>My stats</a>
          )}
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

export function PlayerBlock({ session }: { readonly session: Session }) {
  return (
    <SignedInBlock
      name={session.playerName ?? "Minecraft player"}
      detail={editionOf(session.playerId)}
      playerId={session.playerId}
    />
  );
}

const PAGES = [
  { href: "/settings", label: "Player settings" },
  { href: "/accounts", label: "Connected accounts" },
];

/** Links this site's pages, once there is more than one. */
export function PagesBlock() {
  if (browser.ways() === null) return null;
  return (
    <SidebarBlock title="Your account">
      <ul className="accountCategories">
        {PAGES.map(({ href, label }) => (
          <li key={href}>
            <a
              href={href}
              aria-current={href === location.pathname ? "page" : undefined}
            >
              {label}
            </a>
          </li>
        ))}
      </ul>
    </SidebarBlock>
  );
}

export function InGameBlock() {
  return (
    <SidebarBlock title="In game">
      <p className="stormSiteSidebarContent">
        Type <code>/settings</code> to change your settings without leaving
        Minecraft.
      </p>
    </SidebarBlock>
  );
}
