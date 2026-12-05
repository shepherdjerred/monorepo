package com.shepherdjerred.thestorm.rwfbots.domain.chat;

import com.shepherdjerred.thestorm.rwfbots.domain.bond.BondLevel;
import com.shepherdjerred.thestorm.rwfbots.domain.bond.BondMemory;
import com.shepherdjerred.thestorm.rwfbots.domain.personality.Personality;
import java.util.EnumMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.Set;
import java.util.random.RandomGenerator;

/**
 * Deterministic voice-styled bond chat lines shared between a human player and a bonded bot. Zero
 * LLM calls: every line is drawn from a seeded pool matched to the speaker's {@link ToneStyle},
 * with map names title-cased, lowercase style honoured, and hype speakers punctuated. Pure.
 */
public final class BondLines {

  /** Coarse voice bucket used to match generated lines to a personality's tone. */
  public enum ToneStyle {
    HYPE,
    TERSE,
    WARM,
    COCKY,
    PLAIN
  }

  /** Every bond-driven moment that can produce a voice-styled chat line. */
  public enum Kind {
    ALLY_REUNION,
    ENEMY_REUNION,
    SHARED_HOLD,
    CLUTCH_SAVE_BOT_SAVED_HUMAN,
    CLUTCH_SAVE_HUMAN_SAVED_BOT,
    CO_OBJECTIVE,
    RIVAL_KILL,
    RIVAL_DEATH,
    MEMORY_FORMED,
    LEVEL_UP
  }

  /**
   * Context for generating one bond line.
   *
   * @param kind which bond moment occurred
   * @param humanName display name of the bonded human
   * @param mapName raw or formatted map identifier
   * @param count numeric detail such as enemies held off or remaining HP
   * @param teamName speaker's team display name, or blank in the lobby
   * @param level current bond rank of the pair
   * @param memory optional episodic memory to reference
   */
  public record Prompt(
      Kind kind,
      String humanName,
      String mapName,
      int count,
      String teamName,
      BondLevel level,
      Optional<BondMemory> memory) {}

  private static final Set<String> TERSE_TAGS =
      Set.of(
          "terse", "quiet", "stoic", "hushed", "solemn", "serene", "patient", "clipped", "brisk");

  private static final Set<String> COCKY_TAGS =
      Set.of("cocky", "smug", "brash", "boastful", "snarky", "sarcastic", "mischievous");

  private static final Set<String> HYPE_TAGS =
      Set.of("hype", "loud", "excitable", "giddy", "upbeat", "theatrical", "eager", "energetic");

  private static final Set<String> WARM_TAGS =
      Set.of(
          "warm",
          "friendly",
          "cheerful",
          "helpful",
          "gentle",
          "polite",
          "earnest",
          "cosy",
          "kind",
          "playful",
          "steady",
          "soft-spoken");

  private static final List<String> TERSE_STYLE = List.of("clipped", "whisper");
  private static final List<String> COCKY_STYLE =
      List.of("overconfidence", "smirk", "cocky", "smug", "boast");
  private static final List<String> HYPE_STYLE = List.of("hype", "excited", "promo", "shouts");
  private static final List<String> WARM_STYLE = List.of("warm", "friendly", "gentle", "reassur");

  private static final Map<Kind, Map<ToneStyle, List<String>>> KIND_POOLS = buildKindPools();
  private static final Map<BondMemory.Kind, Map<ToneStyle, List<String>>> MEMORY_REUNION_POOLS =
      buildMemoryReunionPools();

  private BondLines() {}

  /** Classifies {@code speaker} into one of the five {@link ToneStyle} voice buckets. */
  public static ToneStyle toneStyle(Personality speaker) {
    var tags = speaker.voice().toneTags();
    var style = speaker.voice().style().toLowerCase(Locale.ROOT);
    if (matchesAny(tags, TERSE_TAGS)
        || CalloutLines.TERSE.stream().anyMatch(style::contains)
        || TERSE_STYLE.stream().anyMatch(style::contains)) {
      return ToneStyle.TERSE;
    }
    if (matchesAny(tags, COCKY_TAGS)) {
      return ToneStyle.COCKY;
    }
    if (matchesAny(tags, HYPE_TAGS)) {
      return ToneStyle.HYPE;
    }
    if (matchesAny(tags, WARM_TAGS)) {
      return ToneStyle.WARM;
    }
    return styleFallback(style);
  }

  /** Renders one deterministic voice-styled bond line for {@code speaker} and {@code prompt}. */
  public static String line(Personality speaker, Prompt prompt, RandomGenerator random) {
    var options = candidates(speaker, prompt);
    return options.get(random.nextInt(options.size()));
  }

  /** All rendered voice-styled candidate lines for {@code speaker} and {@code prompt}. */
  static List<String> candidates(Personality speaker, Prompt prompt) {
    var style = toneStyle(speaker);
    return selectPool(prompt, style).stream()
        .map(template -> format(speaker, fill(template, prompt)))
        .toList();
  }

  /** Converts a slug such as {@code the-harshest-harvest} into {@code The Harshest Harvest}. */
  public static String formatMapName(String raw) {
    var trimmed = raw.strip();
    if (trimmed.isEmpty()) {
      return "the arena";
    }
    var out = new StringBuilder(trimmed.length());
    var capitalizeNext = true;
    for (var i = 0; i < trimmed.length(); i++) {
      var c = trimmed.charAt(i);
      if (c == '-' || c == '_' || c == ' ') {
        if (!out.isEmpty() && out.charAt(out.length() - 1) != ' ') {
          out.append(' ');
        }
        capitalizeNext = true;
      } else {
        out.append(capitalizeNext ? Character.toUpperCase(c) : Character.toLowerCase(c));
        capitalizeNext = false;
      }
    }
    return out.toString();
  }

  /** Applies lowercase voice formatting and hype exclamation punctuation to {@code text}. */
  static String format(Personality speaker, String text) {
    var formatted = CalloutLines.lowercase(speaker) ? text.toLowerCase(Locale.ROOT) : text;
    if (toneStyle(speaker) == ToneStyle.HYPE && !endsWithPunctuation(formatted)) {
      formatted = formatted + "!";
    }
    return formatted;
  }

  private static ToneStyle styleFallback(String style) {
    if (COCKY_STYLE.stream().anyMatch(style::contains)) {
      return ToneStyle.COCKY;
    }
    if (HYPE_STYLE.stream().anyMatch(style::contains)) {
      return ToneStyle.HYPE;
    }
    if (WARM_STYLE.stream().anyMatch(style::contains)) {
      return ToneStyle.WARM;
    }
    return ToneStyle.PLAIN;
  }

  private static boolean matchesAny(List<String> tags, Set<String> target) {
    for (var tag : tags) {
      if (target.contains(tag.toLowerCase(Locale.ROOT))) {
        return true;
      }
    }
    return false;
  }

  private static boolean endsWithPunctuation(String text) {
    if (text.isEmpty()) {
      return false;
    }
    var last = text.charAt(text.length() - 1);
    return last == '!' || last == '?' || last == '.';
  }

  private static List<String> selectPool(Prompt prompt, ToneStyle style) {
    if (prompt.kind() == Kind.ALLY_REUNION && prompt.memory().isPresent()) {
      var byTone =
          Objects.requireNonNull(MEMORY_REUNION_POOLS.get(prompt.memory().orElseThrow().kind()));
      return Objects.requireNonNull(byTone.get(style));
    }
    var byTone = Objects.requireNonNull(KIND_POOLS.get(prompt.kind()));
    return Objects.requireNonNull(byTone.get(style));
  }

  private static String fill(String template, Prompt prompt) {
    var human = prompt.humanName().isBlank() ? "friend" : prompt.humanName();
    var rawMap =
        prompt
            .memory()
            .map(BondMemory::mapId)
            .filter(id -> !id.isBlank())
            .orElseGet(prompt::mapName);
    var map = formatMapName(rawMap);
    var effectiveCount =
        prompt.memory().map(BondMemory::detailCount).filter(n -> n > 0).orElseGet(prompt::count);
    var team = prompt.teamName().isBlank() ? "the squad" : prompt.teamName();
    var objective =
        prompt.memory().filter(m -> "NUKE".equals(m.roleTag())).isPresent()
            ? "the nuke"
            : "the bomb";
    return template
        .replace("{human}", human)
        .replace("{map}", map)
        .replace("{count}", Integer.toString(effectiveCount))
        .replace("{team}", team)
        .replace("{level}", prompt.level().title())
        .replace("{objective}", objective);
  }

  private record TonePools(
      List<String> hype,
      List<String> terse,
      List<String> warm,
      List<String> cocky,
      List<String> plain) {

    Map<ToneStyle, List<String>> toMap() {
      var map = new EnumMap<ToneStyle, List<String>>(ToneStyle.class);
      map.put(ToneStyle.HYPE, List.copyOf(hype));
      map.put(ToneStyle.TERSE, List.copyOf(terse));
      map.put(ToneStyle.WARM, List.copyOf(warm));
      map.put(ToneStyle.COCKY, List.copyOf(cocky));
      map.put(ToneStyle.PLAIN, List.copyOf(plain));
      return Map.copyOf(map);
    }
  }

  private static Map<BondMemory.Kind, Map<ToneStyle, List<String>>> buildMemoryReunionPools() {
    var out = new EnumMap<BondMemory.Kind, Map<ToneStyle, List<String>>>(BondMemory.Kind.class);
    out.put(
        BondMemory.Kind.LAST_STAND,
        new TonePools(
                List.of(
                    "{human}! Still buzzing from holding off {count} on {map} together",
                    "Back together {human}! Ready to top that {count}-kill stand on {map}",
                    "{human} is on {team}! Remember shutting down {count} on {map}"),
                List.of(
                    "{human}. Still remember {count} on {map}.",
                    "Held off {count} on {map}. Do it again, {human}.",
                    "{human}, {count} on {map} was clean. Ready."),
                List.of(
                    "Good to see you {human}, still proud of holding {count} on {map} with you.",
                    "Glad you're on {team}, {human}! Never forgetting {map} against {count}.",
                    "Hey {human}, ready for another hold like those {count} on {map}?"),
                List.of(
                    "Oh {human}, remember making {count} people regret pushing us on {map}?",
                    "{human} on {team} again, lobby has no idea what we did to {count} on {map}.",
                    "Still undefeated in spirit since we held {count} on {map}, {human}."),
                List.of(
                    "Hey {human}, still remember holding off {count} enemies on {map}.",
                    "Back on {team} with {human} after that {count}-enemy stand on {map}.",
                    "Good to team up again, {human}. That {map} hold against {count} was solid."))
            .toMap());
    out.put(
        BondMemory.Kind.CLUTCH_SAVE,
        new TonePools(
                List.of(
                    "{human}! Still can't believe that clutch save on {map}",
                    "My lifesaver {human} is back on {team}! Shades of {map}",
                    "Let's go {human}! We owe each other another {map} rescue"),
                List.of(
                    "{human}. Good save on {map}.",
                    "Still got your back after {map}, {human}.",
                    "{map} save paid off. Ready, {human}."),
                List.of(
                    "So glad you're here {human}, still grateful for that clutch save on {map}.",
                    "Hey {human}! Feels safe having you on {team} after {map}.",
                    "Good to run with you {human}, we always bail each other out since {map}."),
                List.of(
                    "Relax {human}, I already saved the day on {map}, I can do it again.",
                    "Back with {human}—trying not to need another {map} miracle, yeah?",
                    "That {map} save was cinema, {human}. Let's top it on {team}."),
                List.of(
                    "Hey {human}, still remember that clutch save on {map}.",
                    "Good to have you on {team}, {human}. We had each other's backs on {map}.",
                    "Back together after that {map} rescue, {human}."))
            .toMap());
    out.put(
        BondMemory.Kind.CO_PLANT,
        new TonePools(
                List.of(
                    "{human}! Bomb squad reunited after lighting {objective} on {map}",
                    "Yes {human}! Let's plant like we did on {map}",
                    "Back on {team} with {human}, time to arm {objective} like {map}"),
                List.of(
                    "{human}. Clean plant on {map}.",
                    "Same plan as {map}, {human}. Arm {objective}.",
                    "{map} plant worked. Ready, {human}."),
                List.of(
                    "Hey {human}! Ready to arm {objective} together again like on {map}?",
                    "Glad we're on {team} together {human}, our {map} plant was textbook.",
                    "Good to see you {human}, nobody plants {objective} with me like {map}."),
                List.of(
                    "{human} and me on {team}? They should guard {objective} after {map}.",
                    "Remember how easy we made that {map} plant look, {human}?",
                    "Time to speedrun {objective} again like {map}, {human}."),
                List.of(
                    "Hey {human}, ready for another co-plant like {map}?",
                    "Good to be on {team} with {human} after arming {objective} on {map}.",
                    "Back together {human}, our {map} plant went smooth."))
            .toMap());
    out.put(
        BondMemory.Kind.CO_DEFUSE,
        new TonePools(
                List.of(
                    "{human}! Defuse duo is back after saving {objective} on {map}",
                    "Let's go {human}! Nobody defuses under pressure like we did on {map}",
                    "Reunited with {human}! Still hyped from our {map} defuse"),
                List.of(
                    "{human}. Good defuse on {map}.",
                    "Saved {objective} on {map}. Stay sharp, {human}.",
                    "Defuse partner from {map}. Ready, {human}."),
                List.of(
                    "So glad you're on {team} {human}, still smiling about our {map} defuse.",
                    "Hey {human}, if {objective} lights up we'll handle it just like {map}.",
                    "Always steady with you {human}, that {map} defuse was awesome."),
                List.of(
                    "Honestly {human}, defusing {objective} on {map} was cold-blooded.",
                    "Other team shouldn't bother planting with us on {team} after {map}, {human}.",
                    "Still flexing that {map} defuse, {human}. Ready for round two."),
                List.of(
                    "Hey {human}, still remember defusing {objective} together on {map}.",
                    "Good to team up on {team} again, {human}. Solid defuse back on {map}.",
                    "Back on defuse duty with {human} after {map}."))
            .toMap());
    out.put(
        BondMemory.Kind.CLUTCH_WIN,
        new TonePools(
                List.of(
                    "{human}! Comeback squad is back after stealing {map}",
                    "Oh it's over for them {human}! Remember that clutch win on {map}",
                    "Back on {team} with {human}! Let's channel that {map} comeback"),
                List.of(
                    "{human}. Big comeback on {map}.",
                    "We closed {map} out. Do it again, {human}.",
                    "Good win on {map}, {human}. Ready."),
                List.of(
                    "Hey {human}! Still can't stop thinking about that comeback on {map}.",
                    "So happy to be on {team} with {human} after pulling off {map}.",
                    "We never gave up on {map}, {human}—let's bring that same heart."),
                List.of(
                    "They really let {human} and me team up again after that {map} comeback?",
                    "Never in doubt on {map}, right {human}? Easy run on {team}.",
                    "Still living off that {map} comeback, {human}. Watch this."),
                List.of(
                    "Hey {human}, still remember that comeback win on {map}.",
                    "Good to be back on {team} with you, {human}, after {map}.",
                    "Ready for another strong finish like {map}, {human}."))
            .toMap());
    out.put(
        BondMemory.Kind.RIVAL_DUEL,
        new TonePools(
                List.of(
                    "{human}! Finally on the same side after our war on {map}",
                    "No more trading kills like {map}, {human}—we're on {team} now",
                    "From {map} rivals to {team} teammates, let's roll {human}"),
                List.of(
                    "{human}. Same side this time, unlike {map}.",
                    "Truce after {map}, {human}. Good to have you.",
                    "Better fighting with you than against you like {map}, {human}."),
                List.of(
                    "Glad we're on the same side this time {human}, {map} was intense!",
                    "Hey {human}! Much nicer sharing {team} than dueling you on {map}.",
                    "From rivals on {map} to teammates on {team}—good to have you, {human}."),
                List.of(
                    "Lucky for you we're on {team} after {map}, {human}.",
                    "Guess we call a truce after those {map} duels, {human}.",
                    "Now the rest of the lobby gets to deal with both of us after {map}, {human}."),
                List.of(
                    "Glad we're on the same team after clashing on {map}, {human}.",
                    "Hey {human}, nice change of pace being on {team} together after {map}.",
                    "No rival duels this round, {human}—same side after {map}."))
            .toMap());
    return Map.copyOf(out);
  }

  private static Map<Kind, Map<ToneStyle, List<String>>> buildKindPools() {
    var out = new EnumMap<Kind, Map<ToneStyle, List<String>>>(Kind.class);
    out.put(Kind.ALLY_REUNION, allyReunionPools());
    out.put(Kind.ENEMY_REUNION, enemyReunionPools());
    out.put(Kind.SHARED_HOLD, sharedHoldPools());
    out.put(Kind.CLUTCH_SAVE_BOT_SAVED_HUMAN, botSavedHumanPools());
    out.put(Kind.CLUTCH_SAVE_HUMAN_SAVED_BOT, humanSavedBotPools());
    out.put(Kind.CO_OBJECTIVE, coObjectivePools());
    out.put(Kind.RIVAL_KILL, rivalKillPools());
    out.put(Kind.RIVAL_DEATH, rivalDeathPools());
    out.put(Kind.MEMORY_FORMED, memoryFormedPools());
    out.put(Kind.LEVEL_UP, levelUpPools());
    return Map.copyOf(out);
  }

  private static Map<ToneStyle, List<String>> allyReunionPools() {
    return new TonePools(
            List.of(
                "{human}! Back together on {team}, let's run this",
                "Yooo {human} is here! {team} is stacked now",
                "My favorite squadmate {human}! Let's tear up {map}"),
            List.of(
                "{human}. Good to see you on {team}.",
                "Back together, {human}. Ready.",
                "With you on {team}, {human}."),
            List.of(
                "Hey {human}, so glad we landed on {team} together!",
                "Good to see you again, {human}! I've got your back on {team}.",
                "Always a good match when {human} is on {team}."),
            List.of(
                "Oh nice, {human} is on {team}—this one's already wrapped.",
                "Look who showed up, {human}. Try to keep up on {team}.",
                "Dynamic duo back on {team}, {human}. Feeling sorry for them."),
            List.of(
                "Hey {human}, good to be on {team} together again.",
                "Back in the same squad, {human}. Ready when you are.",
                "Good to team up with you again, {human}."))
        .toMap();
  }

  private static Map<ToneStyle, List<String>> enemyReunionPools() {
    return new TonePools(
            List.of(
                "Nooo {human} on the other team after {map}! Nothing personal",
                "Switching sides after {map} is wild {human}! Bring it on",
                "Hate having to shoot you after {map}, {human}, let's make it a show"),
            List.of(
                "Opposite sides this time, {human}. After {map} too.",
                "Hate having to shoot you after {map}, {human}.",
                "Different teams after {map}, {human}. No holding back."),
            List.of(
                "Aw, hate having to fight you after {map}, {human}! Good luck over there.",
                "Opposite teams after {map}, {human}? I'll still wave before I swing.",
                "Wish you were on my side like {map}, {human}, have a good one!"),
            List.of(
                "Switching sides after {map} is wild {human}, don't expect mercy.",
                "So we're enemies after {map}, {human}? Time to settle who carried.",
                "Watch your corners {human}, I remember how you played on {map}."),
            List.of(
                "Hate having to shoot you after {map}, {human}.",
                "Opposite teams this round after {map}, {human}. Good luck.",
                "Funny seeing you on the other side after {map}, {human}."))
        .toMap();
  }

  private static Map<ToneStyle, List<String>> sharedHoldPools() {
    return new TonePools(
            List.of(
                "{count} down and we're still standing, {human}",
                "{human}! We just held off {count} of them together",
                "Nobody gets past us {human}, that's {count} shut down"),
            List.of(
                "{count} held off, {human}. Keep holding.",
                "That's {count}, {human}. Still solid.",
                "Held {count} together, {human}. Clean."),
            List.of(
                "We held off {count} of them together, {human}! Great teamwork.",
                "Still standing strong after {count} enemies, {human}!",
                "You and me locking it down for {count} straight, {human}!"),
            List.of(
                "{count} tried and {count} failed, right {human}?",
                "Tell them to send more than {count} next time, {human}.",
                "Light work holding {count} with you, {human}."),
            List.of(
                "We just held off {count} enemies together, {human}.",
                "Solid hold with you, {human}—that's {count} down.",
                "Good stand together, {human}, {count} stopped."))
        .toMap();
  }

  private static Map<ToneStyle, List<String>> botSavedHumanPools() {
    return new TonePools(
            List.of(
                "Got you {human}! Nobody touches my partner",
                "Not on my watch {human}! Eat up and keep rolling",
                "Clutched that peel for you {human}! Stay up"),
            List.of(
                "Got you, {human}. Heal up.",
                "Cleared them off you, {human}.",
                "Safe now, {human}."),
            List.of(
                "Got them off you, {human}! Take a second to heal up.",
                "I've got your back, {human}, glad I made it in time!",
                "Safe now {human}, I wasn't letting them finish you."),
            List.of(
                "You owe me one for that save, {human}.",
                "Right on cue, {human}. Try not to make it that close next time.",
                "Saved your skin there {human}, you're welcome."),
            List.of(
                "Got them off you, {human}. Heal up.",
                "Close one {human}, I've got you covered.",
                "Saved you there, {human}—you're clear."))
        .toMap();
  }

  private static Map<ToneStyle, List<String>> humanSavedBotPools() {
    return new TonePools(
            List.of(
                "{human} WITH THE CLUTCH SAVE! Thought I was done",
                "Huge peel {human}! You literally just saved my life",
                "WHAT A SAVE {human}! Owe you big for that one"),
            List.of(
                "Good save, {human}. Thanks.", "Owe you one, {human}.", "Clutch peel, {human}."),
            List.of(
                "Thank you {human}! I was one hit away, huge save!",
                "You always show up right when I need it, {human}, thanks!",
                "Lifesaver {human}! I'll return the favor."),
            List.of(
                "Okay, okay, nice save {human}—I almost had it though.",
                "Solid bailout {human}, I'll pretend I planned that bait.",
                "Clutch timing {human}, almost made me look bad."),
            List.of(
                "Thanks for the save, {human}, that was close.",
                "Huge peel, {human}, appreciate it.",
                "Good timing {human}, thought I was out there."))
        .toMap();
  }

  private static Map<ToneStyle, List<String>> coObjectivePools() {
    return new TonePools(
            List.of(
                "Boom! Best objective duo with {human}",
                "Clean teamwork on {objective}, {human}! Let's go",
                "Me and {human} on {objective}—unstoppable"),
            List.of(
                "Clean {objective} work, {human}.",
                "Job done on {objective}, {human}.",
                "Good team play, {human}."),
            List.of(
                "Awesome teamwork on {objective}, {human}!",
                "Always smooth working {objective} with you, {human}.",
                "Great sync on {objective}, {human}!"),
            List.of(
                "Made {objective} look effortless, right {human}?",
                "Textbook {objective} play, {human}—they should take notes.",
                "Fastest hands on {objective} with you, {human}."),
            List.of(
                "Nice work on {objective} together, {human}.",
                "Clean co-op on {objective}, {human}.",
                "Good teamwork getting {objective} done, {human}."))
        .toMap();
  }

  private static Map<ToneStyle, List<String>> rivalKillPools() {
    return new TonePools(
            List.of(
                "Sorry {human}! Had to take that duel",
                "Gotcha this time {human}! Still love teaming with you though",
                "Point to me {human}! Better watch the flank next life"),
            List.of("Sorry, {human}.", "Got you this round, {human}.", "One for me, {human}."),
            List.of(
                "Sorry {human}, felt wrong swinging at you!",
                "Got you this time {human}, hope we're teammates next match!",
                "Nothing personal {human}, good fight!"),
            List.of(
                "Told you I remembered your moves, {human}.",
                "Sit down {human}, I'm taking bragging rights till next lobby.",
                "That's what you get for switching teams, {human}."),
            List.of(
                "Got you that time, {human}. Good fight.",
                "Sorry {human}, had to take it.",
                "One on the board for me, {human}."))
        .toMap();
  }

  private static Map<ToneStyle, List<String>> rivalDeathPools() {
    return new TonePools(
            List.of(
                "Okay {human}! Clean shot, I respect it",
                "No way {human} got me like that! Next one is mine",
                "Alright {human}, you win that round—rematch incoming"),
            List.of("Nice one, {human}.", "Fair play, {human}.", "You got me, {human}."),
            List.of(
                "Nice shot {human}! Glad you're still sharp.",
                "Fair play {human}, you earned that one!",
                "Haha okay {human}, I walked right into that."),
            List.of(
                "Alright {human}, I'll give you that one—don't get used to it.",
                "Lucky swing {human}, I'm coming right back for you.",
                "Fine, clean kill {human}. Score's not settled yet."),
            List.of(
                "Nice kill, {human}. Fair play.",
                "You got me there, {human}.",
                "Good duel, {human}, you took that one."))
        .toMap();
  }

  private static Map<ToneStyle, List<String>> memoryFormedPools() {
    return new TonePools(
            List.of(
                "{human}! Never forgetting what we just pulled off on {map}",
                "One for the highlight reel on {map}, {human}",
                "We're talking about that {map} play forever, {human}"),
            List.of(
                "Won't forget {map}, {human}.",
                "One to remember on {map}, {human}.",
                "Good moment on {map}, {human}."),
            List.of(
                "I'm going to remember that play on {map} for a long time, {human}!",
                "What a moment with you on {map}, {human}.",
                "Glad I got to share that {map} moment with you, {human}!"),
            List.of(
                "Frame that {map} replay and hang it up, {human}.",
                "They're going to remember our {map} run for a while, {human}.",
                "Instant classic on {map}, {human}."),
            List.of(
                "Definitely remembering that moment on {map}, {human}.",
                "Good one to remember from {map}, {human}.",
                "That {map} play with you was something else, {human}."))
        .toMap();
  }

  private static Map<ToneStyle, List<String>> levelUpPools() {
    return new TonePools(
            List.of(
                "{human}! Official {level} status now, let's go",
                "Levelled up to {level} with {human}! Unbeatable duo",
                "From strangers to {level} with {human}! Huge"),
            List.of(
                "{level} with you now, {human}. Solid.",
                "Earned {level}, {human}. Good running with you.",
                "{human}, we're {level} now."),
            List.of(
                "We hit {level} together, {human}! Always glad to have you in the squad.",
                "Honored to be your {level}, {human}!",
                "Reached {level} with you, {human}—here's to many more matches."),
            List.of(
                "{level} with {human} now—lobby's in serious trouble.",
                "Officially {level}, {human}. Best duo on the server.",
                "Hit {level} with you, {human}. Naturally."),
            List.of(
                "Hit {level} together, {human}. Good playing with you.",
                "Officially {level} with you now, {human}.",
                "Nice, we reached {level} together, {human}."))
        .toMap();
  }
}
