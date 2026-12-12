import { z } from "zod";

const volume = z.number().min(0).max(1);
const AudioPreferencesSchema = z.object({
  master: volume,
  music: volume,
  effects: volume,
  muted: z.boolean(),
});
export type AudioPreferences = z.infer<typeof AudioPreferencesSchema>;
export const DEFAULT_AUDIO: AudioPreferences = {
  master: 1,
  music: 0.35,
  effects: 0.7,
  muted: false,
};
const KEY = "scythe.audio.v1";

export function readAudioPreferences(): AudioPreferences {
  try {
    const stored = globalThis.localStorage.getItem(KEY);
    if (stored == null) return DEFAULT_AUDIO;
    const result = AudioPreferencesSchema.safeParse(JSON.parse(stored));
    return result.success ? result.data : DEFAULT_AUDIO;
  } catch {
    return DEFAULT_AUDIO;
  }
}

export function saveAudioPreferences(audio: AudioPreferences): void {
  try {
    globalThis.localStorage.setItem(KEY, JSON.stringify(audio));
  } catch {
    // Private browsers can disable storage; the in-memory mix still applies.
  }
}
