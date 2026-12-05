import { useCallback, useLayoutEffect, useSyncExternalStore } from "react";
import { useAssets } from "#client/app/asset-context.tsx";
import { useUiSelector } from "#client/app/ui-store.ts";
import type { ViewerGameState } from "#engine/types/projection.ts";

function clampVolume(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0;
}

async function tryPlayAudio(
  audio: HTMLAudioElement,
  onBlocked?: () => void,
): Promise<void> {
  try {
    await audio.play();
  } catch {
    onBlocked?.();
  }
}

export function playSfx(
  url: string | null,
  volume: number,
  muted: boolean,
): void {
  if (muted || url === null) {
    return;
  }
  const safeVol = clampVolume(volume);
  if (safeVol <= 0) {
    return;
  }
  try {
    const audio = new Audio();
    audio.preload = "none";
    audio.volume = safeVol;
    audio.src = url;
    void tryPlayAudio(audio);
  } catch {
    // Ignore browser autoplay or headless Audio restrictions.
  }
}

function resolveMusicKey(state: ViewerGameState | null): string | null {
  if (state?.phase !== "playing") {
    return null;
  }
  if (state.turn.activeCombat !== null) {
    const attacker = state.players[state.turn.activeCombat.attackerSeat];
    return `music_${attacker?.faction ?? "polania"}_battle`;
  }
  if (state.turn.pendingFactoryClaim) {
    return "music_factory";
  }
  const activePlayer = state.players[state.turn.activeSeat];
  return activePlayer === undefined
    ? null
    : `music_${activePlayer.faction}_starting`;
}

export function useTriggerSfx(): (key: string) => void {
  const { getAudioUrl } = useAssets();
  const audioMuted = useUiSelector((s) => s.context.audioMuted);
  const sfxVolume = useUiSelector((s) => s.context.sfxVolume);

  return useCallback(
    (key: string) => {
      playSfx(getAudioUrl(key), sfxVolume, audioMuted);
    },
    [getAudioUrl, sfxVolume, audioMuted],
  );
}

type MusicChannel = {
  currentUrl: string | null;
  currentAudio: HTMLAudioElement | null;
  fadingOut: HTMLAudioElement[];
  targetVolume: number;
  blockedAutoplay: boolean;
  intervalId: ReturnType<typeof setInterval> | null;
  subscribers: number;
};

const channel: MusicChannel = {
  currentUrl: null,
  currentAudio: null,
  fadingOut: [],
  targetVolume: 0,
  blockedAutoplay: false,
  intervalId: null,
  subscribers: 0,
};

function stopAudio(audio: HTMLAudioElement): void {
  try {
    audio.pause();
    audio.removeAttribute("src");
  } catch {
    // Ignore cleanup errors.
  }
}

function createLoopTrack(url: string): HTMLAudioElement | null {
  try {
    const audio = new Audio();
    audio.preload = "none";
    audio.loop = true;
    audio.volume = 0;
    audio.src = url;
    return audio;
  } catch {
    return null;
  }
}

function tickFade(): void {
  const step = 0.08;
  if (channel.currentAudio !== null) {
    const diff = channel.targetVolume - channel.currentAudio.volume;
    channel.currentAudio.volume =
      Math.abs(diff) <= step
        ? channel.targetVolume
        : clampVolume(channel.currentAudio.volume + Math.sign(diff) * step);
  }
  const remaining: HTMLAudioElement[] = [];
  for (const oldAudio of channel.fadingOut) {
    const nextVol = Math.max(0, oldAudio.volume - step);
    oldAudio.volume = nextVol;
    if (nextVol <= 0.01) {
      stopAudio(oldAudio);
    } else {
      remaining.push(oldAudio);
    }
  }
  channel.fadingOut = remaining;
}

function handleUserGesture(): void {
  if (!channel.blockedAutoplay || channel.currentAudio === null) {
    return;
  }
  channel.blockedAutoplay = false;
  void tryPlayAudio(channel.currentAudio, () => {
    channel.blockedAutoplay = true;
  });
}

function subscribeMusicLifecycle(_onStoreChange: () => void): () => void {
  channel.subscribers += 1;
  if (channel.subscribers === 1) {
    channel.intervalId = globalThis.setInterval(tickFade, 60);
    globalThis.addEventListener("pointerdown", handleUserGesture, {
      passive: true,
    });
    globalThis.addEventListener("keydown", handleUserGesture, {
      passive: true,
    });
  }
  return () => {
    channel.subscribers = Math.max(0, channel.subscribers - 1);
    if (channel.subscribers === 0) {
      if (channel.intervalId !== null) {
        globalThis.clearInterval(channel.intervalId);
        channel.intervalId = null;
      }
      globalThis.removeEventListener("pointerdown", handleUserGesture);
      globalThis.removeEventListener("keydown", handleUserGesture);
      if (channel.currentAudio !== null) {
        stopAudio(channel.currentAudio);
        channel.currentAudio = null;
        channel.currentUrl = null;
      }
      for (const oldAudio of channel.fadingOut) {
        stopAudio(oldAudio);
      }
      channel.fadingOut = [];
    }
  };
}

function getLifecycleSnapshot(): number {
  return 0;
}

function syncMusicDesired(
  targetUrl: string | null,
  targetVolume: number,
): void {
  channel.targetVolume = targetVolume;
  if (channel.currentUrl !== targetUrl) {
    if (channel.currentAudio !== null) {
      channel.fadingOut.push(channel.currentAudio);
      channel.currentAudio = null;
    }
    channel.currentUrl = targetUrl;
    if (targetUrl !== null) {
      const nextAudio = createLoopTrack(targetUrl);
      if (nextAudio !== null) {
        channel.currentAudio = nextAudio;
        void tryPlayAudio(nextAudio, () => {
          channel.blockedAutoplay = true;
        });
      }
    }
  }
}

export function useScytheAudio(state: ViewerGameState | null): {
  readonly triggerSfx: (key: string) => void;
} {
  const { getAudioUrl } = useAssets();
  const audioMuted = useUiSelector((s) => s.context.audioMuted);
  const musicVolume = useUiSelector((s) => s.context.musicVolume);
  const triggerSfx = useTriggerSfx();

  useSyncExternalStore(
    subscribeMusicLifecycle,
    getLifecycleSnapshot,
    getLifecycleSnapshot,
  );

  const targetKey = resolveMusicKey(state);
  const targetVolume = audioMuted ? 0 : clampVolume(musicVolume);
  const targetUrl =
    targetKey === null || targetVolume <= 0 ? null : getAudioUrl(targetKey);

  useLayoutEffect(() => {
    syncMusicDesired(targetUrl, targetVolume);
  }, [targetUrl, targetVolume]);

  return { triggerSfx };
}
