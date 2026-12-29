import { useId, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import type { MediaUser } from "#shared/contract.ts";
import {
  ApiError,
  authPost,
  pollPlexLogin,
  readSession,
  sessionBoundary,
} from "./api.ts";
import { ErrorNotice } from "./components.tsx";
import { classNames } from "./ui/class-names.ts";
import styles from "./login.module.css";

const cx = classNames(styles);

const PENDING_LOGIN_KEY = "media.plex-login";
const PLEX_LOGIN_PARAM = "plex_login";
const POLL_INTERVAL_MS = 1500;

const LoginSchema = z.object({
  id: z.string(),
  authorizationUrl: z.url(),
  expiresAt: z.iso.datetime(),
});

const PendingLoginSchema = z.object({
  id: z.string().min(1),
  expiresAt: z.iso.datetime().optional(),
});

type PendingLogin = z.infer<typeof PendingLoginSchema>;

function savePending(login: PendingLogin): void {
  try {
    globalThis.sessionStorage.setItem(PENDING_LOGIN_KEY, JSON.stringify(login));
  } catch {
    // Storage may be blocked; ?plex_login still carries the login ID.
  }
}

function clearPending(): void {
  try {
    globalThis.sessionStorage.removeItem(PENDING_LOGIN_KEY);
  } catch {
    // Ignore unavailable storage.
  }
}

function readStoredPending(nowMs = Date.now()): PendingLogin | null {
  try {
    const raw = globalThis.sessionStorage.getItem(PENDING_LOGIN_KEY);
    if (raw === null) return null;
    const parsed = PendingLoginSchema.safeParse(JSON.parse(raw));
    if (
      !parsed.success ||
      (parsed.data.expiresAt !== undefined &&
        Date.parse(parsed.data.expiresAt) <= nowMs)
    ) {
      clearPending();
      return null;
    }
    return parsed.data;
  } catch {
    clearPending();
    return null;
  }
}

function currentSearch(): string {
  try {
    return globalThis.location.search;
  } catch {
    return "";
  }
}

function readPending(nowMs = Date.now()): PendingLogin | null {
  const stored = readStoredPending(nowMs);
  const search = currentSearch();
  if (search.length > 0) {
    const fromUrl = new URLSearchParams(search).get(PLEX_LOGIN_PARAM)?.trim();
    if (fromUrl !== undefined && fromUrl.length > 0) {
      return stored?.id === fromUrl ? stored : { id: fromUrl };
    }
  }
  return stored;
}

function stripUrlParam(): boolean {
  try {
    const { pathname, search, hash } = globalThis.location;
    const params = new URLSearchParams(search);
    if (!params.has(PLEX_LOGIN_PARAM)) return false;
    params.delete(PLEX_LOGIN_PARAM);
    const nextSearch = params.toString();
    const nextUrl = `${pathname}${nextSearch.length > 0 ? `?${nextSearch}` : ""}${hash}`;
    globalThis.history.replaceState(globalThis.history.state, "", nextUrl);
    return true;
  } catch {
    return false;
  }
}

function isRecoverableRace(error: unknown): boolean {
  if (!(error instanceof ApiError)) return false;
  return (
    (error.status === 409 && error.code === "login_consumed") ||
    (error.status === 401 && error.code === "login_expired")
  );
}

async function recoverExistingSession(): Promise<MediaUser | null> {
  try {
    return await readSession();
  } catch {
    return sessionBoundary.getSnapshot().user ?? null;
  }
}

async function startLogin() {
  const login = await authPost("/plex/start", LoginSchema);
  savePending({ id: login.id, expiresAt: login.expiresAt });
  globalThis.location.assign(login.authorizationUrl);
  return login;
}

async function pollPendingLogin(id: string) {
  try {
    const result = await pollPlexLogin(id);
    if (result.status === "authenticated") clearPending();
    return result;
  } catch (error) {
    clearPending();
    if (isRecoverableRace(error)) {
      const user = await recoverExistingSession();
      if (user !== null) {
        return { status: "authenticated" as const, user };
      }
    }
    throw error;
  }
}

function pollRefetchInterval(query: {
  state: { status: string; data?: { status: string } | undefined };
}): number | false {
  return query.state.status === "error" ||
    query.state.data?.status === "authenticated"
    ? false
    : POLL_INTERVAL_MS;
}

function stripLoginOnMount(node: HTMLElement | null): void {
  if (node !== null) stripUrlParam();
}

export const plexLoginFlow = {
  storageKey: PENDING_LOGIN_KEY,
  pollIntervalMs: POLL_INTERVAL_MS,
  readPending,
  savePending,
  clearPending,
  stripUrlParam,
  start: startLogin,
  poll: pollPendingLogin,
  refetchInterval: pollRefetchInterval,
};

const POSTER_BANDS_PATH =
  "M-240-220h480v44h-480ZM-240-132h480v44h-480ZM-240-44h480v44h-480ZM-240 44h480v44h-480ZM-240 132h480v44h-480Z";
const SPROCKETS_PATH =
  "M-106-136h8v14h-8ZM-106-96h8v14h-8ZM-106-56h8v14h-8ZM-106-16h8v14h-8ZM-106 24h8v14h-8Z";
const APERTURE_TICKS_PATH = "M0-116v22M0 62v22M-100-16h22M78-16h22";
const SUN_RINGS = [
  [108, "artClayMid"],
  [70, "artTanFill"],
  [36, "artLampFill"],
  [88, "artAperture"],
] as const;
const STARBURSTS = [
  [
    "M444 130C446 164 458 176 492 178C458 180 446 192 444 226C442 192 430 180 396 178C430 176 442 164 444 130Z",
    "artStarPrimary",
  ],
  [
    "M444 162C445 173 449 177 460 178C449 179 445 183 444 194C443 183 439 179 428 178C439 177 443 173 444 162Z",
    "artStarCore",
  ],
  [
    "M508 224C509 236 513 240 525 241C513 242 509 246 508 258C507 246 503 242 491 241C503 240 507 236 508 224Z",
    "artStarGold",
  ],
  [
    "M132 604C133 617 138 622 151 623C138 624 133 629 132 642C131 629 126 624 113 623C126 622 131 617 132 604Z",
    "artStarCream",
  ],
] as const;

type FrameRect = readonly [
  x: number,
  y: number,
  width: number,
  height: number,
  rx: number,
  token: string,
];

const BACK_FRAME_RECTS: readonly FrameRect[] = [
  [-122, -156, 276, 352, 16, "artShadow"],
  [-138, -176, 276, 352, 16, "artMat"],
  [-131, -169, 262, 338, 11, "artMatInner"],
  [-116, 138, 94, 5, 2.5, "artCaptionPrimary"],
  [-116, 150, 54, 3.5, 1.75, "artCaptionGold"],
];
const FRONT_FRAME_RECTS: readonly FrameRect[] = [
  [-118, -152, 268, 344, 16, "artShadow"],
  [-134, -172, 268, 344, 16, "artMatFront"],
  [-112, 136, 108, 5, 2.5, "artCaptionPrimary"],
  [-112, 148, 62, 3.5, 1.75, "artCaptionGold"],
];

function renderRects(rects: readonly FrameRect[]) {
  return rects.map(([x, y, width, height, rx, token]) => (
    <rect
      key={`${token}-${String(x)}-${String(y)}`}
      x={x}
      y={y}
      width={width}
      height={height}
      rx={rx}
      className={cx(token)}
    />
  ));
}

function ArtworkFrames({ c1, c2 }: { c1: string; c2: string }) {
  return (
    <>
      <g transform="translate(234 344) rotate(-13)">
        {renderRects(BACK_FRAME_RECTS)}
        <g clipPath={`url(#${c1})`}>
          {renderRects([[-118, -156, 236, 278, 0, "artSageLight"]])}
          <path
            d={POSTER_BANDS_PATH}
            transform="rotate(-28)"
            className={cx("artSageDeep")}
          />
          <path d="M-118 62H118" className={cx("artLampRule")} />
          <path d={SPROCKETS_PATH} className={cx("artSprocket")} />
        </g>
      </g>
      <g transform="translate(394 476) rotate(12)">
        {renderRects(FRONT_FRAME_RECTS)}
        <g clipPath={`url(#${c2})`}>
          {renderRects([[-114, -152, 228, 272, 0, "artClayDeep"]])}
          {SUN_RINGS.map(([r, token]) => (
            <circle key={token} cx="0" cy="-16" r={r} className={cx(token)} />
          ))}
          <path d={APERTURE_TICKS_PATH} className={cx("artAperture")} />
        </g>
      </g>
    </>
  );
}

function LoginArtwork() {
  const id = useId();
  const c1 = `${id}-c1`;
  const c2 = `${id}-c2`;
  return (
    <div className={cx("art")} aria-hidden="true">
      <svg
        className={cx("artSvg")}
        viewBox="0 0 640 800"
        preserveAspectRatio="xMidYMid slice"
        aria-hidden="true"
        focusable="false"
      >
        <defs>
          <clipPath id={c1}>
            <rect x="-118" y="-156" width="236" height="278" rx="8" />
          </clipPath>
          <clipPath id={c2}>
            <rect x="-114" y="-152" width="228" height="272" rx="8" />
          </clipPath>
        </defs>
        {renderRects([[36, 36, 568, 728, 18, "artHairline"]])}
        <path d="M88 210A260 260 0 0 1 542 536" className={cx("artArc")} />
        <ArtworkFrames c1={c1} c2={c2} />
        {STARBURSTS.map(([path, token]) => (
          <path key={path} d={path} className={cx(token)} />
        ))}
        <circle cx="490" cy="148" r="2.75" className={cx("artStarGold")} />
        <circle cx="168" cy="594" r="2.5" className={cx("artStarGold")} />
      </svg>
    </div>
  );
}

export function Login() {
  const queryClient = useQueryClient();
  const [pending, setPending] = useState<PendingLogin | null>(() =>
    readPending(),
  );
  const start = useMutation({ mutationFn: startLogin });
  const poll = useQuery({
    queryKey: ["plex-login", pending?.id],
    enabled: pending !== null,
    queryFn: async () => {
      if (pending === null) throw new Error("Sign-in was not started");
      return pollPendingLogin(pending.id);
    },
    refetchInterval: pollRefetchInterval,
  });

  const handleStartOver = () => {
    const activeId = pending?.id;
    clearPending();
    stripUrlParam();
    setPending(null);
    start.reset();
    if (activeId !== undefined) {
      void queryClient.cancelQueries({ queryKey: ["plex-login", activeId] });
      queryClient.removeQueries({ queryKey: ["plex-login", activeId] });
    }
  };

  const showPolling = pending !== null && !poll.isError;
  const error = start.error ?? (pending === null ? null : poll.error);
  return (
    <main className={cx("screen")} ref={stripLoginOnMount}>
      <LoginArtwork />
      <section className={cx("panel")}>
        <a className={cx("brand")} href="/">
          <span className={cx("brandMark")} aria-hidden="true">
            m
          </span>{" "}
          media<span className={cx("brandDot")}>.</span>
        </a>
        <h1>
          Your next watch.
          <br />
          <em>All in one place.</em>
        </h1>
        <p className={cx("description")}>
          Request a film. Follow a series. Find out when it’s ready. Your shared
          library, with everything taken care of.
        </p>
        {showPolling ? (
          <div className={cx("pending")}>
            <p className={cx("pendingStatus")} role="status">
              Finishing sign-in with Plex…
            </p>
            <button
              type="button"
              className="button subtle"
              onClick={handleStartOver}
            >
              Start over
            </button>
          </div>
        ) : (
          <button
            type="button"
            className={`button primary ${cx("signIn")}`}
            disabled={start.isPending}
            onClick={() => {
              setPending(null);
              start.mutate();
            }}
          >
            {start.isPending ? "Connecting to Plex…" : "Sign in with Plex"}
            <span aria-hidden="true">→</span>
          </button>
        )}
        {error !== null && (
          <div className={cx("feedback")}>
            <ErrorNotice error={error} />
          </div>
        )}
        <p className={cx("note")}>
          For members of this Plex library. Your Plex password stays with Plex.
        </p>
      </section>
    </main>
  );
}
