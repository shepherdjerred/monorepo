export type Way = "minecraft" | "discord";

/** What this page load can do and where it can go. Tests replace the parts. */
export const browser = {
  /**
   * The ways to sign in that work, or null while connected accounts are off.
   * The server writes them into the page.
   */
  ways(): ReadonlySet<Way> | null {
    const listed = document.documentElement.dataset["connections"];
    if (listed === undefined) return null;
    return new Set(
      listed === "minecraft discord" ? ["minecraft", "discord"] : ["minecraft"],
    );
  },
  goTo(url: string): void {
    location.assign(url);
  },
};
