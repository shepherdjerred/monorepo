const WAYS = ["minecraft", "discord", "forum"] as const;
export type Way = (typeof WAYS)[number];

/** What this page load can do and where it can go. Tests replace the parts. */
export const browser = {
  /**
   * The ways to sign in that work, or null while connected accounts are off.
   * The server writes them into the page.
   */
  ways(): ReadonlySet<Way> | null {
    const listed = document.documentElement.dataset["connections"];
    if (listed === undefined) return null;
    const names = new Set(listed.split(" "));
    return new Set(WAYS.filter((way) => names.has(way)));
  },
  /** Where the forum signs out a member's other browsers, while it can be used. */
  forumSignOut(): string | null {
    return document.documentElement.dataset["forumSignOut"] ?? null;
  },
  goTo(url: string): void {
    location.assign(url);
  },
};
