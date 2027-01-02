import type { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import type { AccountStore } from "#account/server/store.ts";
import { Throttle } from "#account/server/throttle.ts";
import type { Forum } from "./forum.ts";

const PATH = "/login/forum/ended";

/**
 * The forum's message that a member's sessions from before some moment must end,
 * such as after a ban or a new password.
 *
 * It can only end sessions that began with that forum user and refuse older
 * passes. The link, the account and its other sessions stay. Every signed message
 * gets the same answer, so it does not tell who has an account here. The forum
 * sends it again until it gets a 204, so nothing depends on it coming once.
 */
export function addForumEndedRoute(
  app: Hono,
  options: {
    /** Undefined without the pass key. Then the route does not exist either. */
    forum: Forum | undefined;
    store: AccountStore;
    /** Whether forum sign-in is on. While it is off, the route does not exist. */
    enabled: () => Promise<boolean>;
    now: () => number;
  },
): void {
  const { forum, store, enabled, now } = options;
  if (forum === undefined) return;
  /**
   * For each forum user, so that banning many members at once works, and for each
   * reason. Someone with a stolen forum login can sign out other browsers again and
   * again, which must not hold up the ban or new password that ends their session.
   * Only signed messages count, or a stranger could use up a member's share.
   */
  const limit = new Throttle({ burst: 30, seconds: 1, maxCallers: 10_000 });

  app.use(PATH, async (c, next) => ((await enabled()) ? next() : c.notFound()));
  app.post(PATH, bodyLimit({ maxSize: 8 * 1024 }), async (c) => {
    // Anyone can send a form that does not parse.
    const form = await c.req.parseBody().catch(() => ({}));
    const { data } = z.object({ report: z.string() }).safeParse(form);
    const ended = forum.readEnded(data?.report, now());
    if (ended === null) return c.json({ error: "invalid" }, 400);
    const { identity, reason, ...ending } = ended;
    const caller = `${identity.subject} ${reason}`;
    if (!limit.allows(caller, now())) return c.json({ error: "limited" }, 429);
    limit.record(caller, now());
    store.accounts.endSessionsFrom(identity, ending, now());
    return c.body(null, 204);
  });
}
