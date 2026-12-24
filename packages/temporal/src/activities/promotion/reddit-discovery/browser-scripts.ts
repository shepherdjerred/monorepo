export const MCSERVERS_COMPOSER_URL =
  "https://www.reddit.com/r/mcservers/submit/";

const standaloneCommunities: Readonly<Record<string, string>> = {
  "reddit-mcservers": "mcservers",
  "reddit-minecraftserver": "MinecraftServer",
  "reddit-minecraftserverfinder": "MinecraftServerFinder",
  "reddit-minecraftservers": "MinecraftServers",
  "reddit-minecraftsmps": "MinecraftSMPs",
  "reddit-minecraft-realms": "Minecraft_Realms",
  "reddit-smp": "smp",
};

export function redditStandaloneComposer(targetId: string) {
  const community = standaloneCommunities[targetId];
  return community === undefined
    ? undefined
    : `https://www.reddit.com/r/${community}/submit/`;
}

export function isRedditStandaloneComposerUrl(
  targetId: string,
  address: string | URL,
): boolean {
  const community = standaloneCommunities[targetId];
  if (community === undefined) return false;
  const url = typeof address === "string" ? URL.parse(address) : address;
  if (
    url?.origin !== "https://www.reddit.com" ||
    url.port !== "" ||
    url.username !== "" ||
    url.password !== "" ||
    url.search !== "" ||
    url.hash !== ""
  )
    return false;
  const lower = url.pathname.toLowerCase();
  const expected = `/r/${community.toLowerCase()}/submit`;
  return lower === expected || lower === `${expected}/`;
}

export function redditCreatedPostUrl(targetId: string, address: string) {
  const composer = redditStandaloneComposer(targetId);
  if (composer === undefined) return;
  const url = new URL(address);
  if (url.searchParams.getAll("created").length !== 1) return;
  const community = new URL(composer).pathname.replace(/submit\/$/, "");
  const id = /^t3_([a-z0-9]+)$/.exec(
    url.searchParams.get("created") ?? "",
  )?.[1];
  return id !== undefined &&
    url.origin === "https://www.reddit.com" &&
    url.pathname.toLowerCase() === community.toLowerCase()
    ? `${url.origin}${community}comments/${id}/`
    : undefined;
}

// Public Reddit author ID, verified against u/the_storm_mc's own posts.
const stormRedditAuthorId = "t2_2oycbt47sw";

function browserAccessScript(modernMcservers: boolean) {
  return String.raw`(() => {
  const header = document.querySelector('#header-bottom-right .user a');
  const modern = ${String(modernMcservers)};
  const app = modern ? document.querySelector('shreddit-app[user-logged-in]') : null;
  const drafts = modern ? document.querySelector('drafts-modal[prefixed-name]') : null;
  const poster = modern ? document.querySelector('community-author-flair[username]') : null;
  const postId = /^\/r\/\w+\/comments\/([a-z0-9]+)(?:\/|$)/i.exec(location.pathname)?.[1];
  const post = modern && postId ? document.querySelector('shreddit-post[id="t3_' + postId + '"],shreddit-post[post-id="t3_' + postId + '"]') : null;
  const userId = app?.getAttribute('logged-in-user-id');
  const draftsUser = drafts?.getAttribute('prefixed-name')?.replace(/^(?:\/user\/|u\/)/i, '').replace(/\/$/, '');
  const posterUser = poster?.getAttribute('username');
  // Most modern subreddit composers omit community-author-flair. Require the
  // signed-in Storm account ID and matching drafts owner on every composer,
  // and never ignore a conflicting author flair when one is rendered.
  const composerUser = posterUser
    ? ((!userId || userId === ${JSON.stringify(stormRedditAuthorId)}) &&
        draftsUser?.toLowerCase() === posterUser.toLowerCase()
        ? posterUser
        : null)
    : (userId === ${JSON.stringify(stormRedditAuthorId)} &&
        draftsUser?.toLowerCase() === 'the_storm_mc'
        ? draftsUser
        : null);
  const postUser = userId && post?.getAttribute('author-id') === userId ? post.getAttribute('author') : null;
  const hasContent = document.querySelector('#siteTable, .subreddit-rules-page, .rules-page') !== null || (modern && (post !== null || drafts !== null));
  const status = performance.getEntriesByType('navigation')[0]?.responseStatus;
  const error = [document.title, ...Array.from(document.querySelectorAll('h1, .interstitial, .error, .error-page')).filter(node => node.getClientRects().length > 0).map(node => node.textContent || ''), ...(hasContent ? [] : [document.body?.innerText || ''])].join(' ').slice(0, 12000);
  const siteChallenge = document.querySelector('#challenge-running, #cf-challenge-running') !== null || /verify (?:that )?you are human|checking your browser|just a moment|security check|blocked by network security|whoa there,? pardner/i.test(error);
  const widgetSelector = '.g-recaptcha, iframe[src*="captcha"], [data-hcaptcha-sitekey]';
  const checkVisibility = modern || location.hostname !== 'old.reddit.com';
  const isVisibleWidget = (node) => {
    if (typeof node.getBoundingClientRect !== 'function' || typeof getComputedStyle !== 'function') return true;
    const bounds = node.getBoundingClientRect();
    const style = getComputedStyle(node);
    return bounds.width > 0 && bounds.height > 0 && style.visibility === 'visible' && style.display !== 'none';
  };
  const widget = checkVisibility
    ? Array.from(document.querySelectorAll(widgetSelector)).find(isVisibleWidget) ?? null
    : document.querySelector(widgetSelector);
  const composerChallenge = !siteChallenge && /^\/r\/\w+\/submit\/?$/i.test(location.pathname) &&
    (modern ? widget !== null : widget?.closest('form#newlink') != null);
  const wait = /try again in\s+(\d+)\s+(second|minute|hour)s?/i.exec(error);
  const seconds = wait ? Number(wait[1]) * (wait[2].toLowerCase() === 'hour' ? 3600 : wait[2].toLowerCase() === 'minute' ? 60 : 1) : null;
  return {
    oldReddit: location.hostname === 'old.reddit.com',
    loggedInUsername: modern ? (app ? (postId ? postUser : composerUser) : null) : (header?.textContent?.trim() || null),
    composerIdentityPending: modern && app !== null && !postId && (!draftsUser || (!posterUser && !userId)),
    siteChallenge,
    widgetChallenge: widget !== null,
    challenge: siteChallenge || widget !== null,
    composerChallenge,
    serverError: status >= 500,
    rateLimited: status === 429 || /too many requests|rate limit exceeded|you've been doing that a lot|you are doing that too much/i.test(error),
    retryAfterSeconds: seconds,
    cursorExpired: /invalid (?:after|cursor)|expired (?:after|cursor)|cursor (?:is )?(?:invalid|expired)/i.test(error),
  };
})()`;
}

/** Read-only metadata, used only after the browser scans the corresponding DOM. */
export const redditBrowserAccessScript = browserAccessScript(false);
export const mcserversModernBrowserAccessScript = browserAccessScript(true);

export function redditFeedPageScript(limit: number): string {
  return `(() => {
    const listing = document.querySelector('#siteTable');
    if (!listing) throw new Error('Old Reddit listing did not render');
    const posts = Array.from(listing.querySelectorAll('.thing.link')).slice(0, ${String(limit)}).map(post => {
      const title = post.querySelector('a.title');
      const permalink = post.querySelector('a.comments');
      const link = new URL(permalink?.getAttribute('href') || '', location.href);
      if (!['old.reddit.com', 'www.reddit.com'].includes(link.hostname) || link.protocol !== 'https:') throw new Error('Foreign Reddit post permalink');
      return {
        id: (post.getAttribute('data-fullname') || '').replace(/^t3_/, ''),
        subreddit: post.getAttribute('data-subreddit') || link.pathname.split('/')[2],
        url: 'https://www.reddit.com' + link.pathname,
        author: post.getAttribute('data-author') || post.querySelector('.tagline .author')?.textContent?.trim() || '[deleted]',
        title: title?.textContent?.trim(),
        createdAt: post.querySelector('.tagline time[datetime]')?.getAttribute('datetime'),
        flair: post.querySelector('.linkflairlabel')?.textContent?.trim() || null,
        sticky: post.classList.contains('stickied') || post.querySelector('.stickied-tagline') !== null,
        removed: post.classList.contains('spam') || post.classList.contains('removed'),
        locked: post.classList.contains('locked') || post.querySelector('.locked-tagline') !== null,
        archived: post.classList.contains('archived') || post.querySelector('.archived-tagline') !== null,
        over18: post.classList.contains('over18') || post.querySelector('.nsfw-stamp') !== null,
      };
    });
    const next = listing.querySelector('.next-button a[href]') || document.querySelector('.next-button a[href]');
    return {posts, next: next ? new URL(next.getAttribute('href'), location.href).href : null};
  })()`;
}

export const redditRulesScript = `(() => {
  const rules = document.querySelector('.subreddit-rules-page, .rules-page');
  if (!rules) throw new Error('Old Reddit rules did not render');
  // The page rendered; an empty one means the community posted no rules.
  return rules.innerText?.trim() || rules.textContent?.trim() || 'This community has posted no rules.';
})()`;

export function redditListingScript(limit: number): string {
  return `(() => {
    const listing = document.querySelector('#siteTable');
    if (!listing) throw new Error('Old Reddit listing did not render');
    return Array.from(listing.querySelectorAll('.thing.link')).slice(0, ${String(limit)}).map(post => {
      const title = post.querySelector('a.title');
      const permalink = post.querySelector('a.comments');
      const link = new URL(permalink?.getAttribute('href') || '', location.href);
      const parts = link.pathname.split('/');
      return {
        id: (post.getAttribute('data-fullname') || '').replace(/^t3_/, ''),
        subreddit: post.getAttribute('data-subreddit') || parts[2],
        url: 'https://www.reddit.com' + link.pathname,
        author: post.getAttribute('data-author') || post.querySelector('.tagline .author')?.textContent?.trim() || '[deleted]',
        title: title?.textContent?.trim(),
        createdAt: post.querySelector('.tagline time[datetime]')?.getAttribute('datetime'),
      };
    });
  })()`;
}

export function redditThreadScript(
  account: string,
  includeComments = false,
): string {
  return String.raw`(() => {
    const parts = location.pathname.split('/');
    const id = parts[4];
    const post = document.querySelector('#siteTable .thing.link[data-fullname="t3_' + id + '"]');
    if (!post) throw new Error('Exact old Reddit post did not render');
    const body = post.querySelector('.usertext-body .md')?.textContent?.trim() || '';
    const comments = Array.from(document.querySelectorAll('.commentarea .thing.comment'));
    const thread = {
      id,
      subreddit: post.getAttribute('data-subreddit') || parts[2],
      url: 'https://www.reddit.com/r/' + parts[2] + '/comments/' + id + '/',
      author: post.getAttribute('data-author') || post.querySelector('.tagline .author')?.textContent?.trim() || '[deleted]',
      title: post.querySelector('a.title')?.textContent?.trim(),
      body,
      createdAt: post.querySelector('.tagline time[datetime]')?.getAttribute('datetime'),
      ownReplyIds: comments.filter(comment => (comment.getAttribute('data-author') || comment.querySelector(':scope > .entry .tagline .author')?.textContent || '').trim().toLowerCase() === ${JSON.stringify(account.toLowerCase())}).map(comment => (comment.getAttribute('data-fullname') || '').replace(/^t1_/, '')),
      commentsComplete: document.querySelector('.commentarea .morecomments, .commentarea .morechildren, .commentarea .deepthread') === null,
      removed: post.classList.contains('spam') || /^\[(?:removed|deleted)\]$/i.test(body),
      locked: post.classList.contains('locked') || post.querySelector('.locked-tagline') !== null || document.querySelector('.commentarea .locked-infobar') !== null,
      archived: post.classList.contains('archived') || post.querySelector('.archived-tagline') !== null || document.querySelector('.commentarea .archived-infobar') !== null,
      loggedInUsername: document.querySelector('#header-bottom-right .user a')?.textContent?.trim() || null,
    };
    if (!${String(includeComments)}) return thread;
    const ownIds = new Set(thread.ownReplyIds);
    return {
      post: thread,
      comments: comments.flatMap(comment => {
        const fullname = comment.getAttribute('data-fullname') || '';
        if (!/^t1_[a-z0-9]+$/.test(fullname)) return [];
        const id = fullname.slice(3);
        const entry = comment.querySelector(':scope > .entry');
        const parent = comment.parentElement?.closest('.thing.comment[data-fullname]');
        const createdAt = Date.parse(entry?.querySelector('.tagline time[datetime]')?.getAttribute('datetime'));
        return [{
          id,
          parentId: parent?.getAttribute('data-fullname') || 't3_' + thread.id,
          body: entry?.querySelector('.usertext-body .md')?.textContent?.trim() || null,
          createdAt: Number.isFinite(createdAt) ? new Date(createdAt).toISOString() : null,
          isStormReply: ownIds.has(id),
        }];
      }),
    };
  })()`;
}

export const redditCommentReceiptScript = `(() => {
  const parts = location.pathname.split('/').filter(Boolean);
  const id = parts[5];
  if (!id || !/^[a-z0-9]+$/.test(id)) return null;
  if (location.hostname === 'www.reddit.com') {
    const comment = document.querySelector('shreddit-comment[thingid="t1_' + id + '"]');
    if (!comment) return null;
    const body = comment.querySelector('[slot="comment"]');
    if (body?.closest('shreddit-comment') !== comment || !body.getClientRects().length) return null;
    const created = comment.getAttribute('created') || comment.getAttribute('created-timestamp') || comment.querySelector(':scope time[datetime]')?.getAttribute('datetime');
    const createdAt = Date.parse(created);
    return {
      id,
      author: comment.getAttribute('author'),
      body: body.innerText?.trim(),
      createdAt: Number.isFinite(createdAt) ? new Date(createdAt).toISOString() : null,
      parentId: comment.getAttribute('parentid') || (comment.getAttribute('depth') === '0' ? comment.getAttribute('postid') : null),
    };
  }
  const comment = document.querySelector('.thing.comment[data-fullname="t1_' + id + '"]');
  if (!comment) return null;
  const entry = comment.querySelector(':scope > .entry');
  const parent = comment.parentElement?.closest('.thing');
  return {
    id,
    author: comment.getAttribute('data-author') || entry?.querySelector('.tagline .author')?.textContent?.trim(),
    body: entry?.querySelector('.usertext-body .md')?.textContent?.trim(),
    createdAt: entry?.querySelector('.tagline time[datetime]')?.getAttribute('datetime'),
    parentId: parent?.getAttribute('data-fullname') || 't3_' + parts[3],
  };
})()`;
