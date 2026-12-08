import type { AutocompleteInteraction } from "discord.js";
import {
  isAudioPath,
  searchLibrary,
  type LibraryEntry,
} from "@shepherdjerred/streambot/sources/library.ts";
import { MusicError } from "@shepherdjerred/streambot/music/errors.ts";
import {
  librarySource,
  type FileSource,
} from "@shepherdjerred/streambot/music/playlist-files.ts";
import type { CommandBotDeps } from "./command-bot-deps.ts";

const CHOICE_LIMIT = 25;
const VALUE_LIMIT = 100;

function audioEntries(entries: readonly LibraryEntry[]): LibraryEntry[] {
  return entries.filter((entry) => isAudioPath(entry.path));
}

/** A choice value unique across library roots: the root label, then the relative path. */
function choiceValue(entry: LibraryEntry): string {
  return entry.library + "/" + entry.relativePath;
}

/** Autocomplete choices for local audio files; each value names the file's root and path. */
export function libraryTrackChoices(
  entries: readonly LibraryEntry[],
  typed: string,
): { name: string; value: string }[] {
  const audio = audioEntries(entries).filter(
    (entry) => choiceValue(entry).length <= VALUE_LIMIT,
  );
  const matches =
    typed.trim() === ""
      ? audio
          .toSorted((a, b) => a.title.localeCompare(b.title))
          .slice(0, CHOICE_LIMIT)
      : searchLibrary(audio, typed, CHOICE_LIMIT);
  return matches.map((entry) => ({
    name: (entry.title + " - " + entry.library).slice(0, VALUE_LIMIT),
    value: choiceValue(entry),
  }));
}

/** The audio file a `track` option names: a picked root/path, or the best title match. */
export function resolveLibraryTrack(
  entries: readonly LibraryEntry[],
  value: string,
): FileSource {
  const audio = audioEntries(entries);
  const picked =
    audio.find((entry) => choiceValue(entry) === value) ??
    searchLibrary(audio, value, 1)[0];
  if (picked === undefined)
    throw new MusicError(
      404,
      "file_missing",
      "No local music file matches that. Pick one from the suggestions.",
    );
  return librarySource(picked);
}

/** `/music playlist add track:` autocompletes from the local music library. */
export async function handleMusicAutocomplete(
  interaction: AutocompleteInteraction,
  deps: CommandBotDeps,
): Promise<void> {
  const focused = interaction.options.getFocused(true);
  if (
    interaction.commandName !== "music" ||
    interaction.options.getSubcommandGroup(false) !== "playlist" ||
    interaction.options.getSubcommand(false) !== "add" ||
    focused.name !== "track"
  ) {
    await interaction.respond([]);
    return;
  }
  await interaction.respond(libraryTrackChoices(deps.library(), focused.value));
}
