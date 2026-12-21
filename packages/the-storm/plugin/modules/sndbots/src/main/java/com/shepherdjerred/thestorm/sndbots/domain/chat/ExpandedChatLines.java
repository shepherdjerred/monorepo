package com.shepherdjerred.thestorm.sndbots.domain.chat;

import com.shepherdjerred.thestorm.sndbots.domain.SndbotsCopy;
import com.shepherdjerred.thestorm.sndbots.domain.chat.BondLines.ToneStyle;
import com.shepherdjerred.thestorm.sndbots.domain.personality.Personality;
import java.util.EnumMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.random.RandomGenerator;
import java.util.regex.Pattern;

/**
 * Deterministic general chat classification and voice-styled replies for all bots: intent-aware
 * answers to humans (with warmer phrasing for bonded bots on direct mentions), teammate save
 * thanks, multi-kill hype, and urgent fuse callouts. Pure.
 */
public final class ExpandedChatLines {

  /** What a human's chat line is trying to communicate. */
  public enum HumanIntent {
    DIRECT_MENTION,
    GREETING,
    GOOD_LUCK,
    GOOD_GAME,
    COMPLIMENT,
    KIT_QUESTION,
    PLAN_QUESTION,
    CALL_FOR_HELP,
    OTHER
  }

  /**
   * Context for generating a bot's reply to a human chat line.
   *
   * @param intent classified intent of what the human said
   * @param humanName display name of the human speaker
   * @param bonded whether the speaking bot shares a bond with {@code humanName}
   */
  public record ReplyContext(HumanIntent intent, String humanName, boolean bonded) {}

  private static final Pattern CALL_FOR_HELP =
      Pattern.compile(
          "(?i)\\b(help(\\s+me)?|cover\\s+me|need\\s+(cover|help|backup|peel|assist)"
              + "|backup|save\\s+me|peel(\\s+me)?|on\\s+me|pushing\\s+me|assist\\s+me)\\b");

  private static final Pattern GOOD_LUCK =
      Pattern.compile("(?i)\\b(gl\\s*hf|glhf|gl|hf|good\\s+luck|have\\s+fun)\\b");

  private static final Pattern GOOD_GAME =
      Pattern.compile("(?i)\\b(gg\\s*wp|ggwp|ggs?|good\\s+game|well\\s+played|wp)\\b");

  private static final Pattern KIT_QUESTION =
      Pattern.compile(
          "(?i)\\b(kits?|loadout)\\b.*\\?|\\b(what|which|best|good|recommend)\\s+(kits?|loadout)\\b"
              + "|^\\W*kits?\\s*\\?*$");

  private static final Pattern PLAN_QUESTION =
      Pattern.compile(
          "(?i)\\b(nuke|plan|strat|strategy|rush|defend|push|split|flank|attack)\\s*\\?"
              + "|\\b(what'?s|whats|any)\\s+(the\\s+)?(plan|strat)\\b"
              + "|\\b(where\\s+(we|are\\s+we)\\s+going|rush\\s+or\\s+defend"
              + "|go\\s+(nuke|red|blue|green|purple|yellow)"
              + "|who'?s\\s+(planting|arming|defusing))\\b");

  private static final Pattern COMPLIMENT =
      Pattern.compile(
          "(?i)\\b(nice(\\s+(shot|one|kill|play|save|job|defuse|plant))?|ns|nj"
              + "|good\\s+(job|shot|save|play)|clutch|clean|ty|tysm|thanks|thx|goat|mvp"
              + "|sick\\s+play|awesome|great\\s+(job|shot|play|kill))\\b");

  private static final Map<HumanIntent, Map<ToneStyle, List<String>>> REPLY_POOLS =
      buildReplyPools();
  private static final Map<ToneStyle, List<String>> BONDED_MENTION_POOLS =
      buildBondedMentionPools();
  private static final Map<ToneStyle, List<String>> TEAMMATE_SAVED_POOLS =
      buildTeammateSavedPools();
  private static final Map<ToneStyle, List<String>> MULTI_KILL_POOLS = buildMultiKillPools();
  private static final Map<ToneStyle, List<String>> MEGA_KILL_POOLS = buildMegaKillPools();
  private static final Map<ToneStyle, List<String>> FUSE_URGENT_POOLS = buildFuseUrgentPools();

  private ExpandedChatLines() {}

  /** Classifies a human chat line deterministically using keyword and phrase patterns. */
  public static HumanIntent classify(String text, boolean directlyMentioned) {
    if (directlyMentioned) {
      return HumanIntent.DIRECT_MENTION;
    }
    var trimmed = text.strip();
    if (trimmed.isEmpty()) {
      return HumanIntent.OTHER;
    }
    if (CALL_FOR_HELP.matcher(trimmed).find()) {
      return HumanIntent.CALL_FOR_HELP;
    }
    if (ChatDirector.GREETING.matcher(trimmed).matches()) {
      return HumanIntent.GREETING;
    }
    if (GOOD_LUCK.matcher(trimmed).find()) {
      return HumanIntent.GOOD_LUCK;
    }
    if (GOOD_GAME.matcher(trimmed).find()) {
      return HumanIntent.GOOD_GAME;
    }
    if (KIT_QUESTION.matcher(trimmed).find()) {
      return HumanIntent.KIT_QUESTION;
    }
    if (PLAN_QUESTION.matcher(trimmed).find()) {
      return HumanIntent.PLAN_QUESTION;
    }
    if (COMPLIMENT.matcher(trimmed).find()) {
      return HumanIntent.COMPLIMENT;
    }
    return HumanIntent.OTHER;
  }

  /** Renders a deterministic voice-styled reply for {@code speaker} to {@code context}. */
  public static String reply(Personality speaker, ReplyContext context, RandomGenerator random) {
    var options = replyCandidates(speaker, context);
    return options.get(random.nextInt(options.size()));
  }

  /** All rendered reply candidates for {@code speaker} and {@code context}. */
  static List<String> replyCandidates(Personality speaker, ReplyContext context) {
    var style = BondLines.toneStyle(speaker);
    var pool =
        context.intent() == HumanIntent.DIRECT_MENTION && context.bonded()
            ? Objects.requireNonNull(BONDED_MENTION_POOLS.get(style))
            : Objects.requireNonNull(
                Objects.requireNonNull(REPLY_POOLS.get(context.intent())).get(style));
    var human =
        context.humanName().isBlank() ? SndbotsCopy.chatDefaultHuman() : context.humanName();
    return pool.stream()
        .map(line -> BondLines.format(speaker, line.replace("{human}", human)))
        .toList();
  }

  /** Renders a thank-you line from a bot that was just saved by {@code saverName}. */
  public static String teammateSaved(
      Personality speaker, String saverName, RandomGenerator random) {
    var options = teammateSavedCandidates(speaker, saverName);
    return options.get(random.nextInt(options.size()));
  }

  /** All rendered thank-you candidates for {@code speaker} saved by {@code saverName}. */
  static List<String> teammateSavedCandidates(Personality speaker, String saverName) {
    var style = BondLines.toneStyle(speaker);
    var pool = Objects.requireNonNull(TEAMMATE_SAVED_POOLS.get(style));
    var saver = saverName.isBlank() ? SndbotsCopy.chatDefaultTeammate() : saverName;
    return pool.stream()
        .map(line -> BondLines.format(speaker, line.replace("{saver}", saver)))
        .toList();
  }

  /** Renders a hype line from a teammate celebrating {@code killerName}'s kill streak. */
  public static String multiKill(
      Personality speaker, String killerName, int streak, RandomGenerator random) {
    var options = multiKillCandidates(speaker, killerName, streak);
    return options.get(random.nextInt(options.size()));
  }

  /** All rendered hype candidates celebrating {@code killerName}'s kill streak. */
  static List<String> multiKillCandidates(Personality speaker, String killerName, int streak) {
    var style = BondLines.toneStyle(speaker);
    var pool =
        Objects.requireNonNull((streak >= 5 ? MEGA_KILL_POOLS : MULTI_KILL_POOLS).get(style));
    var killer = killerName.isBlank() ? SndbotsCopy.chatDefaultTeammate() : killerName;
    var streakText = Integer.toString(streak);
    return pool.stream()
        .map(line ->
            BondLines.format(
                speaker, line.replace("{killer}", killer).replace("{streak}", streakText)))
        .toList();
  }

  /** Renders an urgent fuse warning naming {@code bombName} and {@code secondsLeft}. */
  public static String fuseUrgent(
      Personality speaker, String bombName, int secondsLeft, RandomGenerator random) {
    var options = fuseUrgentCandidates(speaker, bombName, secondsLeft);
    return options.get(random.nextInt(options.size()));
  }

  /** All rendered urgent fuse candidates naming {@code bombName} and {@code secondsLeft}. */
  static List<String> fuseUrgentCandidates(Personality speaker, String bombName, int secondsLeft) {
    var style = BondLines.toneStyle(speaker);
    var pool = Objects.requireNonNull(FUSE_URGENT_POOLS.get(style));
    var bomb = bombName.isBlank() ? SndbotsCopy.chatBombDefault() : bombName;
    var seconds = Integer.toString(Math.max(1, secondsLeft));
    return pool.stream()
        .map(line ->
            BondLines.format(speaker, line.replace("{bomb}", bomb).replace("{seconds}", seconds)))
        .toList();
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

  private static Map<ToneStyle, List<String>> buildBondedMentionPools() {
    return new TonePools(
            SndbotsCopy.chatBondedMentionHype(),
            SndbotsCopy.chatBondedMentionTerse(),
            SndbotsCopy.chatBondedMentionWarm(),
            SndbotsCopy.chatBondedMentionCocky(),
            SndbotsCopy.chatBondedMentionPlain())
        .toMap();
  }

  private static Map<HumanIntent, Map<ToneStyle, List<String>>> buildReplyPools() {
    var out = new EnumMap<HumanIntent, Map<ToneStyle, List<String>>>(HumanIntent.class);
    out.put(
        HumanIntent.DIRECT_MENTION,
        new TonePools(
                SndbotsCopy.chatReplyDirectMentionHype(),
                SndbotsCopy.chatReplyDirectMentionTerse(),
                SndbotsCopy.chatReplyDirectMentionWarm(),
                SndbotsCopy.chatReplyDirectMentionCocky(),
                SndbotsCopy.chatReplyDirectMentionPlain())
            .toMap());
    out.put(
        HumanIntent.GREETING,
        new TonePools(
                SndbotsCopy.chatReplyGreetingHype(),
                SndbotsCopy.chatReplyGreetingTerse(),
                SndbotsCopy.chatReplyGreetingWarm(),
                SndbotsCopy.chatReplyGreetingCocky(),
                SndbotsCopy.chatReplyGreetingPlain())
            .toMap());
    out.put(
        HumanIntent.GOOD_LUCK,
        new TonePools(
                SndbotsCopy.chatReplyGoodLuckHype(),
                SndbotsCopy.chatReplyGoodLuckTerse(),
                SndbotsCopy.chatReplyGoodLuckWarm(),
                SndbotsCopy.chatReplyGoodLuckCocky(),
                SndbotsCopy.chatReplyGoodLuckPlain())
            .toMap());
    out.put(
        HumanIntent.GOOD_GAME,
        new TonePools(
                SndbotsCopy.chatReplyGoodGameHype(),
                SndbotsCopy.chatReplyGoodGameTerse(),
                SndbotsCopy.chatReplyGoodGameWarm(),
                SndbotsCopy.chatReplyGoodGameCocky(),
                SndbotsCopy.chatReplyGoodGamePlain())
            .toMap());
    out.put(
        HumanIntent.COMPLIMENT,
        new TonePools(
                SndbotsCopy.chatReplyComplimentHype(),
                SndbotsCopy.chatReplyComplimentTerse(),
                SndbotsCopy.chatReplyComplimentWarm(),
                SndbotsCopy.chatReplyComplimentCocky(),
                SndbotsCopy.chatReplyComplimentPlain())
            .toMap());
    out.put(
        HumanIntent.KIT_QUESTION,
        new TonePools(
                SndbotsCopy.chatReplyKitQuestionHype(),
                SndbotsCopy.chatReplyKitQuestionTerse(),
                SndbotsCopy.chatReplyKitQuestionWarm(),
                SndbotsCopy.chatReplyKitQuestionCocky(),
                SndbotsCopy.chatReplyKitQuestionPlain())
            .toMap());
    out.put(
        HumanIntent.PLAN_QUESTION,
        new TonePools(
                SndbotsCopy.chatReplyPlanQuestionHype(),
                SndbotsCopy.chatReplyPlanQuestionTerse(),
                SndbotsCopy.chatReplyPlanQuestionWarm(),
                SndbotsCopy.chatReplyPlanQuestionCocky(),
                SndbotsCopy.chatReplyPlanQuestionPlain())
            .toMap());
    out.put(
        HumanIntent.CALL_FOR_HELP,
        new TonePools(
                SndbotsCopy.chatReplyCallForHelpHype(),
                SndbotsCopy.chatReplyCallForHelpTerse(),
                SndbotsCopy.chatReplyCallForHelpWarm(),
                SndbotsCopy.chatReplyCallForHelpCocky(),
                SndbotsCopy.chatReplyCallForHelpPlain())
            .toMap());
    out.put(
        HumanIntent.OTHER,
        new TonePools(
                SndbotsCopy.chatReplyOtherHype(),
                SndbotsCopy.chatReplyOtherTerse(),
                SndbotsCopy.chatReplyOtherWarm(),
                SndbotsCopy.chatReplyOtherCocky(),
                SndbotsCopy.chatReplyOtherPlain())
            .toMap());
    return Map.copyOf(out);
  }

  private static Map<ToneStyle, List<String>> buildTeammateSavedPools() {
    return new TonePools(
            SndbotsCopy.chatTeammateSavedHype(),
            SndbotsCopy.chatTeammateSavedTerse(),
            SndbotsCopy.chatTeammateSavedWarm(),
            SndbotsCopy.chatTeammateSavedCocky(),
            SndbotsCopy.chatTeammateSavedPlain())
        .toMap();
  }

  private static Map<ToneStyle, List<String>> buildMultiKillPools() {
    return new TonePools(
            SndbotsCopy.chatMultiKillHype(),
            SndbotsCopy.chatMultiKillTerse(),
            SndbotsCopy.chatMultiKillWarm(),
            SndbotsCopy.chatMultiKillCocky(),
            SndbotsCopy.chatMultiKillPlain())
        .toMap();
  }

  private static Map<ToneStyle, List<String>> buildMegaKillPools() {
    return new TonePools(
            SndbotsCopy.chatMegaKillHype(),
            SndbotsCopy.chatMegaKillTerse(),
            SndbotsCopy.chatMegaKillWarm(),
            SndbotsCopy.chatMegaKillCocky(),
            SndbotsCopy.chatMegaKillPlain())
        .toMap();
  }

  private static Map<ToneStyle, List<String>> buildFuseUrgentPools() {
    return new TonePools(
            SndbotsCopy.chatFuseUrgentHype(),
            SndbotsCopy.chatFuseUrgentTerse(),
            SndbotsCopy.chatFuseUrgentWarm(),
            SndbotsCopy.chatFuseUrgentCocky(),
            SndbotsCopy.chatFuseUrgentPlain())
        .toMap();
  }
}
