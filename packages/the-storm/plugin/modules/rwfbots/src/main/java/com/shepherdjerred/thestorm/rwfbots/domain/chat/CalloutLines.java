package com.shepherdjerred.thestorm.rwfbots.domain.chat;

import com.shepherdjerred.thestorm.rwfbots.domain.RwfbotsCopy;
import com.shepherdjerred.thestorm.rwfbots.domain.personality.Personality;
import com.shepherdjerred.thestorm.rwfbots.domain.team.Callout;
import java.util.EnumMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.random.RandomGenerator;

/**
 * Puts a {@link Callout} into words, short as a player types in a fight, in the speaker's voice: a
 * terse or quiet personality says the fewest words, a loud one shouts, and one whose style is
 * lowercase types in lowercase. Placeholders: {@code {place}}, {@code {name}} (the human addressed
 * or the teammate on the fuse) and {@code {bearing}}. Pure.
 */
public final class CalloutLines {

  /** Style notes that mean a personality types in lowercase. */
  static final List<String> LOWERCASE = List.of("lowercase", "lower-case", "lower case");

  /** Style notes that mean a personality uses as few words as it can. */
  static final List<String> TERSE = List.of("few words", "one or two words", "two-word", "terse");

  private CalloutLines() {}

  /** How a personality types its calls. */
  enum Register {
    PLAIN,
    TERSE,
    LOUD
  }

  /**
   * The line {@code speaker} types for {@code callout}; {@code name} is the display name of its
   * subject, if it has one.
   */
  public static String line(
      Callout callout,
      Optional<String> name,
      Optional<Personality> speaker,
      RandomGenerator random) {
    var register = speaker.map(CalloutLines::register).orElse(Register.PLAIN);
    var pool = pool(callout, name.isPresent() && callout.subject().isPresent(), register);
    var template = pool.get(random.nextInt(pool.size()));
    if (speaker.filter(CalloutLines::lowercase).isPresent())
      template = template.toLowerCase(Locale.ROOT);
    var text =
        template
            .replace("{place}", callout.place())
            .replace("{name}", name.orElse(""))
            .replace("{bearing}", callout.bearing().orElseGet(RwfbotsCopy::calloutBearingClose));
    if (register == Register.LOUD && !text.endsWith("!")) text = text + "!";
    return text;
  }

  static Register register(Personality bot) {
    var style = bot.voice().style().toLowerCase(Locale.ROOT);
    var tones = bot.voice().toneTags();
    if (TERSE.stream().anyMatch(style::contains)
        || tones.stream().anyMatch(Chattiness.QUIET_TONES::contains)) return Register.TERSE;
    if (tones.stream().anyMatch(Chattiness.LOUD_TONES::contains)) return Register.LOUD;
    return Register.PLAIN;
  }

  static boolean lowercase(Personality bot) {
    var style = bot.voice().style().toLowerCase(Locale.ROOT);
    return LOWERCASE.stream().anyMatch(style::contains);
  }

  /**
   * One kind's phrasings: plain and terse, each for a call about a place and for one that names its
   * subject.
   */
  private record Pools(
      List<String> plain, List<String> terse, List<String> named, List<String> namedTerse) {

    static Pools of(List<String> plain, List<String> terse) {
      return new Pools(plain, terse, plain, terse);
    }

    List<String> pick(boolean byName, boolean briefly) {
      if (byName) return briefly ? namedTerse : named;
      return briefly ? terse : plain;
    }
  }

  private static final Map<Callout.Kind, Pools> POOLS = pools();

  private static Map<Callout.Kind, Pools> pools() {
    var out = new EnumMap<Callout.Kind, Pools>(Callout.Kind.class);
    out.put(
        Callout.Kind.ENEMY_PLANTING,
        Pools.of(RwfbotsCopy.calloutEnemyPlantingPlain(), RwfbotsCopy.calloutEnemyPlantingTerse()));
    out.put(
        Callout.Kind.NEED_DEFUSE,
        Pools.of(RwfbotsCopy.calloutNeedDefusePlain(), RwfbotsCopy.calloutNeedDefuseTerse()));
    out.put(
        Callout.Kind.RETAKING,
        Pools.of(RwfbotsCopy.calloutRetakingPlain(), RwfbotsCopy.calloutRetakingTerse()));
    out.put(
        Callout.Kind.DEFUSING,
        new Pools(
            RwfbotsCopy.calloutDefusingPlain(),
            RwfbotsCopy.calloutDefusingTerse(),
            RwfbotsCopy.calloutDefusingNamed(),
            RwfbotsCopy.calloutDefusingNamedTerse()));
    out.put(
        Callout.Kind.PLANTING,
        new Pools(
            RwfbotsCopy.calloutPlantingPlain(),
            RwfbotsCopy.calloutPlantingTerse(),
            RwfbotsCopy.calloutPlantingNamed(),
            RwfbotsCopy.calloutPlantingNamedTerse()));
    out.put(
        Callout.Kind.COVERING,
        new Pools(
            RwfbotsCopy.calloutCoveringPlain(),
            RwfbotsCopy.calloutCoveringTerse(),
            RwfbotsCopy.calloutCoveringNamed(),
            RwfbotsCopy.calloutCoveringNamedTerse()));
    out.put(
        Callout.Kind.HELPING,
        new Pools(
            RwfbotsCopy.calloutHelpingPlain(),
            RwfbotsCopy.calloutHelpingTerse(),
            RwfbotsCopy.calloutHelpingNamed(),
            RwfbotsCopy.calloutHelpingNamedTerse()));
    out.put(
        Callout.Kind.NEED_HELP,
        Pools.of(RwfbotsCopy.calloutNeedHelpPlain(), RwfbotsCopy.calloutNeedHelpTerse()));
    out.put(
        Callout.Kind.ENEMY,
        new Pools(
            RwfbotsCopy.calloutEnemyPlain(),
            RwfbotsCopy.calloutEnemyTerse(),
            RwfbotsCopy.calloutEnemyNamed(),
            RwfbotsCopy.calloutEnemyNamedTerse()));
    return Map.copyOf(out);
  }

  /** The phrasings for {@code callout}; a sighting names its human only with a bearing. */
  private static List<String> pool(Callout callout, boolean named, Register register) {
    var byName = named && (callout.kind() != Callout.Kind.ENEMY || callout.bearing().isPresent());
    return java.util.Objects.requireNonNull(POOLS.get(callout.kind()))
        .pick(byName, register == Register.TERSE);
  }
}
