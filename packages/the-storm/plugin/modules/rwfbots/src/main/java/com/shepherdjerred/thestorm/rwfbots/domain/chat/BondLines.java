package com.shepherdjerred.thestorm.rwfbots.domain.chat;

import com.shepherdjerred.thestorm.rwfbots.domain.RwfbotsCopy;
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
      return RwfbotsCopy.bondDefaultMapLobby();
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
    var human = prompt.humanName().isBlank() ? RwfbotsCopy.chatDefaultHuman() : prompt.humanName();
    var rawMap =
        prompt
            .memory()
            .map(BondMemory::mapId)
            .filter(id -> !id.isBlank())
            .orElseGet(prompt::mapName);
    var map = formatMapName(rawMap);
    var effectiveCount =
        prompt.memory().map(BondMemory::detailCount).filter(n -> n > 0).orElseGet(prompt::count);
    var team = prompt.teamName().isBlank() ? RwfbotsCopy.bondChatDefaultTeam() : prompt.teamName();
    var objective =
        prompt.memory().filter(m -> "NUKE".equals(m.roleTag())).isPresent()
            ? RwfbotsCopy.chatBombNuke()
            : RwfbotsCopy.chatBombDefault();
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
                RwfbotsCopy.bondChatMemoryReunionLastStandHype(),
                RwfbotsCopy.bondChatMemoryReunionLastStandTerse(),
                RwfbotsCopy.bondChatMemoryReunionLastStandWarm(),
                RwfbotsCopy.bondChatMemoryReunionLastStandCocky(),
                RwfbotsCopy.bondChatMemoryReunionLastStandPlain())
            .toMap());
    out.put(
        BondMemory.Kind.CLUTCH_SAVE,
        new TonePools(
                RwfbotsCopy.bondChatMemoryReunionClutchSaveHype(),
                RwfbotsCopy.bondChatMemoryReunionClutchSaveTerse(),
                RwfbotsCopy.bondChatMemoryReunionClutchSaveWarm(),
                RwfbotsCopy.bondChatMemoryReunionClutchSaveCocky(),
                RwfbotsCopy.bondChatMemoryReunionClutchSavePlain())
            .toMap());
    out.put(
        BondMemory.Kind.CO_PLANT,
        new TonePools(
                RwfbotsCopy.bondChatMemoryReunionCoPlantHype(),
                RwfbotsCopy.bondChatMemoryReunionCoPlantTerse(),
                RwfbotsCopy.bondChatMemoryReunionCoPlantWarm(),
                RwfbotsCopy.bondChatMemoryReunionCoPlantCocky(),
                RwfbotsCopy.bondChatMemoryReunionCoPlantPlain())
            .toMap());
    out.put(
        BondMemory.Kind.CO_DEFUSE,
        new TonePools(
                RwfbotsCopy.bondChatMemoryReunionCoDefuseHype(),
                RwfbotsCopy.bondChatMemoryReunionCoDefuseTerse(),
                RwfbotsCopy.bondChatMemoryReunionCoDefuseWarm(),
                RwfbotsCopy.bondChatMemoryReunionCoDefuseCocky(),
                RwfbotsCopy.bondChatMemoryReunionCoDefusePlain())
            .toMap());
    out.put(
        BondMemory.Kind.CLUTCH_WIN,
        new TonePools(
                RwfbotsCopy.bondChatMemoryReunionClutchWinHype(),
                RwfbotsCopy.bondChatMemoryReunionClutchWinTerse(),
                RwfbotsCopy.bondChatMemoryReunionClutchWinWarm(),
                RwfbotsCopy.bondChatMemoryReunionClutchWinCocky(),
                RwfbotsCopy.bondChatMemoryReunionClutchWinPlain())
            .toMap());
    out.put(
        BondMemory.Kind.RIVAL_DUEL,
        new TonePools(
                RwfbotsCopy.bondChatMemoryReunionRivalDuelHype(),
                RwfbotsCopy.bondChatMemoryReunionRivalDuelTerse(),
                RwfbotsCopy.bondChatMemoryReunionRivalDuelWarm(),
                RwfbotsCopy.bondChatMemoryReunionRivalDuelCocky(),
                RwfbotsCopy.bondChatMemoryReunionRivalDuelPlain())
            .toMap());
    return Map.copyOf(out);
  }

  private static Map<Kind, Map<ToneStyle, List<String>>> buildKindPools() {
    var out = new EnumMap<Kind, Map<ToneStyle, List<String>>>(Kind.class);
    out.put(
        Kind.ALLY_REUNION,
        new TonePools(
                RwfbotsCopy.bondChatAllyReunionHype(),
                RwfbotsCopy.bondChatAllyReunionTerse(),
                RwfbotsCopy.bondChatAllyReunionWarm(),
                RwfbotsCopy.bondChatAllyReunionCocky(),
                RwfbotsCopy.bondChatAllyReunionPlain())
            .toMap());
    out.put(
        Kind.ENEMY_REUNION,
        new TonePools(
                RwfbotsCopy.bondChatEnemyReunionHype(),
                RwfbotsCopy.bondChatEnemyReunionTerse(),
                RwfbotsCopy.bondChatEnemyReunionWarm(),
                RwfbotsCopy.bondChatEnemyReunionCocky(),
                RwfbotsCopy.bondChatEnemyReunionPlain())
            .toMap());
    out.put(
        Kind.SHARED_HOLD,
        new TonePools(
                RwfbotsCopy.bondChatSharedHoldHype(),
                RwfbotsCopy.bondChatSharedHoldTerse(),
                RwfbotsCopy.bondChatSharedHoldWarm(),
                RwfbotsCopy.bondChatSharedHoldCocky(),
                RwfbotsCopy.bondChatSharedHoldPlain())
            .toMap());
    out.put(
        Kind.CLUTCH_SAVE_BOT_SAVED_HUMAN,
        new TonePools(
                RwfbotsCopy.bondChatBotSavedHumanHype(),
                RwfbotsCopy.bondChatBotSavedHumanTerse(),
                RwfbotsCopy.bondChatBotSavedHumanWarm(),
                RwfbotsCopy.bondChatBotSavedHumanCocky(),
                RwfbotsCopy.bondChatBotSavedHumanPlain())
            .toMap());
    out.put(
        Kind.CLUTCH_SAVE_HUMAN_SAVED_BOT,
        new TonePools(
                RwfbotsCopy.bondChatHumanSavedBotHype(),
                RwfbotsCopy.bondChatHumanSavedBotTerse(),
                RwfbotsCopy.bondChatHumanSavedBotWarm(),
                RwfbotsCopy.bondChatHumanSavedBotCocky(),
                RwfbotsCopy.bondChatHumanSavedBotPlain())
            .toMap());
    out.put(
        Kind.CO_OBJECTIVE,
        new TonePools(
                RwfbotsCopy.bondChatCoObjectiveHype(),
                RwfbotsCopy.bondChatCoObjectiveTerse(),
                RwfbotsCopy.bondChatCoObjectiveWarm(),
                RwfbotsCopy.bondChatCoObjectiveCocky(),
                RwfbotsCopy.bondChatCoObjectivePlain())
            .toMap());
    out.put(
        Kind.RIVAL_KILL,
        new TonePools(
                RwfbotsCopy.bondChatRivalKillHype(),
                RwfbotsCopy.bondChatRivalKillTerse(),
                RwfbotsCopy.bondChatRivalKillWarm(),
                RwfbotsCopy.bondChatRivalKillCocky(),
                RwfbotsCopy.bondChatRivalKillPlain())
            .toMap());
    out.put(
        Kind.RIVAL_DEATH,
        new TonePools(
                RwfbotsCopy.bondChatRivalDeathHype(),
                RwfbotsCopy.bondChatRivalDeathTerse(),
                RwfbotsCopy.bondChatRivalDeathWarm(),
                RwfbotsCopy.bondChatRivalDeathCocky(),
                RwfbotsCopy.bondChatRivalDeathPlain())
            .toMap());
    out.put(
        Kind.MEMORY_FORMED,
        new TonePools(
                RwfbotsCopy.bondChatMemoryFormedHype(),
                RwfbotsCopy.bondChatMemoryFormedTerse(),
                RwfbotsCopy.bondChatMemoryFormedWarm(),
                RwfbotsCopy.bondChatMemoryFormedCocky(),
                RwfbotsCopy.bondChatMemoryFormedPlain())
            .toMap());
    out.put(
        Kind.LEVEL_UP,
        new TonePools(
                RwfbotsCopy.bondChatLevelUpHype(),
                RwfbotsCopy.bondChatLevelUpTerse(),
                RwfbotsCopy.bondChatLevelUpWarm(),
                RwfbotsCopy.bondChatLevelUpCocky(),
                RwfbotsCopy.bondChatLevelUpPlain())
            .toMap());
    return Map.copyOf(out);
  }
}
