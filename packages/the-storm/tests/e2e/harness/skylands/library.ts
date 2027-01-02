/** Solves the puzzles of the first Sunken Library. */
import type { Bot } from "mineflayer";
import type { Vec3 } from "vec3";
import { waitUntil } from "#e2e/harness/bot.ts";
import type { RconClient } from "#e2e/harness/rcon.ts";
import { goTo, library } from "#e2e/harness/skylands/landmarks.ts";

/** The right answers, as the copy file has them. */
const RIGHT: ReadonlySet<string> = await readAnswers();

async function readAnswers(): Promise<Set<string>> {
  const copy = new URL(
    "../../../../plugin/modules/landmarks/src/main/resources/copy/landmarks.yml",
    import.meta.url,
  );
  const text = await Bun.file(copy).text();
  const answers = text.matchAll(/ = ([^|"]+) \| /gu);
  return new Set([...answers].map((found) => found[1] ?? ""));
}

function near(at: Vec3, mark: Vec3): boolean {
  return Math.hypot(at.x - mark.x - 0.5, at.z - mark.z - 0.5) < 1;
}

/** The mark under the right answer, or under a wrong one. */
function answer(bot: Bot, right: boolean): Vec3 | undefined {
  const texts = Object.values(bot.entities)
    .filter((entity) => entity.name === "text_display")
    .map((entity) => ({
      at: entity.position,
      words: JSON.stringify(entity.metadata),
    }));
  return library.answers.find((mark) => {
    const over = texts.find((text) => near(text.at, mark));
    if (over === undefined) return false;
    return (
      [...RIGHT].some((words) => over.words.includes(`"${words}"`)) === right
    );
  });
}

/** Steps off every mark, then onto the one with this answer. */
export async function answerRiddle(
  rcon: RconClient,
  bot: Bot,
  right: boolean,
): Promise<void> {
  await goTo(rcon, bot, library.riddle);
  await waitUntil(
    "the answers hang over the marks",
    () => answer(bot, true) !== undefined && answer(bot, false) !== undefined,
    20_000,
  );
  const mark = answer(bot, right);
  if (mark === undefined) throw new Error("no such answer");
  await goTo(rcon, bot, mark);
}

/** The pitch of each mark, in order. */
const PITCHES = [0.7, 0.94, 1.26, 1.68];

/** Writes down the notes as the marks play them. */
export function listen(bot: Bot): number[] {
  const heard: number[] = [];
  const hear = (at: Vec3, pitch: number) => {
    const mark = library.notes.findIndex((note) => near(at, note));
    const own = PITCHES[mark];
    if (own !== undefined && Math.abs(own - pitch) < 0.05) heard.push(mark);
  };
  bot.on("soundEffectHeard", (...sound) => {
    hear(sound[1], sound[3]);
  });
  bot.on("hardcodedSoundEffectHeard", (...sound) => {
    hear(sound[2], sound[4]);
  });
  return heard;
}

/** Repeats rounds of three and four notes. */
export async function repeatEcho(
  rcon: RconClient,
  bot: Bot,
  heard: number[],
  over: () => boolean,
): Promise<void> {
  await goTo(rcon, bot, library.echo);
  for (const length of [3, 4]) {
    heard.length = 0;
    await waitUntil(
      `a round of ${length.toString()} notes is played`,
      () => heard.length >= length,
      40_000,
    );
    const round = heard.slice(0, length);
    for (const note of round) {
      const before = heard.length;
      const mark = library.notes[note];
      if (mark === undefined) throw new Error("no such note");
      await goTo(rcon, bot, mark);
      await waitUntil(
        "the mark answers",
        () => heard.length > before || over(),
        15_000,
      );
    }
    await goTo(rcon, bot, library.echo);
  }
  await waitUntil("the echo is solved", over, 10_000);
}
