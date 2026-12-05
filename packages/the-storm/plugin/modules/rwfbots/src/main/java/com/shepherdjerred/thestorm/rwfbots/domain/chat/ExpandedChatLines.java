package com.shepherdjerred.thestorm.rwfbots.domain.chat;

import com.shepherdjerred.thestorm.rwfbots.domain.chat.BondLines.ToneStyle;
import com.shepherdjerred.thestorm.rwfbots.domain.personality.Personality;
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
    var human = context.humanName().isBlank() ? "friend" : context.humanName();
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
    var saver = saverName.isBlank() ? "teammate" : saverName;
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
    var killer = killerName.isBlank() ? "teammate" : killerName;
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
    var bomb = bombName.isBlank() ? "the bomb" : bombName;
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
            List.of(
                "Yo {human}! Always ready when you call",
                "Right here {human}! Say the word and we push",
                "Hey {human}! My favorite partner, what's the play"),
            List.of(
                "Here, {human}. On you.", "Always got you, {human}.", "Right beside you, {human}."),
            List.of(
                "Always here for you, {human}! What do you need?",
                "Hey {human}, got your back like always!",
                "Right here with you, {human}! Let's do this."),
            List.of(
                "Called for the best partner you've got, {human}?",
                "Relax {human}, I'm already watching your angle.",
                "You know I'm locked in for you, {human}."),
            List.of(
                "Right here with you, {human}. What's the play?",
                "Always got your back, {human}.",
                "Hey {human}, ready to run it together."))
        .toMap();
  }

  private static Map<HumanIntent, Map<ToneStyle, List<String>>> buildReplyPools() {
    var out = new EnumMap<HumanIntent, Map<ToneStyle, List<String>>>(HumanIntent.class);
    out.put(HumanIntent.DIRECT_MENTION, directMentionPools());
    out.put(HumanIntent.GREETING, greetingPools());
    out.put(HumanIntent.GOOD_LUCK, goodLuckPools());
    out.put(HumanIntent.GOOD_GAME, goodGamePools());
    out.put(HumanIntent.COMPLIMENT, complimentPools());
    out.put(HumanIntent.KIT_QUESTION, kitQuestionPools());
    out.put(HumanIntent.PLAN_QUESTION, planQuestionPools());
    out.put(HumanIntent.CALL_FOR_HELP, callForHelpPools());
    out.put(HumanIntent.OTHER, otherPools());
    return Map.copyOf(out);
  }

  private static Map<ToneStyle, List<String>> directMentionPools() {
    return new TonePools(
            List.of(
                "Yo {human}! I'm locked in, what's up",
                "Right here {human}! Let's make a play",
                "You called {human}? Ready to roll"),
            List.of("Yeah, {human}.", "Listening, {human}.", "Here. What's the call, {human}?"),
            List.of(
                "Hey {human}! What's up?",
                "Right here, {human}, need a hand?",
                "Hi {human}, I've got ears on!"),
            List.of(
                "Need the MVP, {human}?",
                "Yeah {human}, try to keep up.",
                "Present and carrying, {human}."),
            List.of(
                "Yeah {human}, what's up?",
                "Here, {human}. What's the plan?",
                "Listening, {human}."))
        .toMap();
  }

  private static Map<ToneStyle, List<String>> greetingPools() {
    return new TonePools(
            List.of("Hey {human}! Let's go", "Yo {human}! Ready to tear it up"),
            List.of("Hey, {human}.", "Yo."),
            List.of("Hey {human}, glad you're here!", "Hello {human}!"),
            List.of("Hey {human}, ready to watch a clinic?", "Yo {human}, try to keep up."),
            List.of("Hey {human}.", "Hi {human}, ready to play."))
        .toMap();
  }

  private static Map<ToneStyle, List<String>> goodLuckPools() {
    return new TonePools(
            List.of(
                "GLHF {human}! Let's make this a banger",
                "Good luck everyone! No holding back",
                "GLHF! Time to pop off"),
            List.of("glhf.", "gl.", "glhf, {human}."),
            List.of(
                "Good luck and have fun, {human}!",
                "glhf everyone, hope it's a great round!",
                "You too {human}, have a good one!"),
            List.of(
                "glhf {human}, you're gonna need it.",
                "Good luck—hope you brought extra gapples.",
                "glhf, don't blink when the gates drop."),
            List.of(
                "glhf {human}.", "Good luck, have fun everyone.", "glhf, let's have a good match."))
        .toMap();
  }

  private static Map<ToneStyle, List<String>> goodGamePools() {
    return new TonePools(
            List.of(
                "GG {human}! What a match",
                "GGWP! Run that back anytime",
                "Huge GG everyone! That was wild"),
            List.of("gg.", "gg wp.", "gg, {human}."),
            List.of(
                "gg {human}! That was a really fun round.",
                "Good game everyone, well played!",
                "gg wp {human}, thanks for the match!"),
            List.of(
                "gg {human}, almost had me sweating.",
                "gg wp, same time next lobby?",
                "gg, clean work all around."),
            List.of("gg {human}.", "Good game, well played.", "gg wp everyone."))
        .toMap();
  }

  private static Map<ToneStyle, List<String>> complimentPools() {
    return new TonePools(
            List.of(
                "Appreciate it {human}! We're just getting warmed up",
                "Let's go {human}! Team diff right there",
                "Haha thanks {human}! Felt clean"),
            List.of("Thanks, {human}.", "Appreciate it.", "You too, {human}."),
            List.of(
                "Thank you {human}! Couldn't do it without the squad.",
                "Appreciate that {human}, you're playing great too!",
                "Thanks {human}! Good teamwork."),
            List.of(
                "All in a day's work, {human}.",
                "Wait till you see the next one, {human}.",
                "Naturally, {human}—appreciate the recognition."),
            List.of("Thanks {human}.", "Appreciate it, {human}.", "Good teamwork, {human}."))
        .toMap();
  }

  private static Map<ToneStyle, List<String>> kitQuestionPools() {
    return new TonePools(
            List.of(
                "Trooper if you want to brawl, Demoman if you want booms, {human}",
                "Can't go wrong with Trooper or Longbow, {human}! Play what feels fast",
                "Pick whatever lets you dive the bomb, {human}"),
            List.of(
                "Trooper is steady. Longbow for range.",
                "Trooper for fights, Anchor for bomb.",
                "Go Trooper if unsure, {human}."),
            List.of(
                "Trooper is super reliable {human}, or Shortbow if you like skirmishing!",
                "Depends on the map {human}—Trooper for frontlines, Longbow to hold angles.",
                "Pick whatever feels comfy {human}, I'll cover the other role!"),
            List.of(
                "Trooper wins duels if you can hit your swings, {human}.",
                "Anything works if you outplay them, {human}—I like Trooper or Rewind.",
                "Grab Trooper {human}, leave the fancy tricks to me."),
            List.of(
                "Trooper is solid all around, Longbow if you want range, {human}.",
                "Trooper for pushing, Shortbow or Longbow for defense.",
                "Go Trooper or Rewind depending on how aggressive you want to play."))
        .toMap();
  }

  private static Map<ToneStyle, List<String>> planQuestionPools() {
    return new TonePools(
            List.of(
                "Push together and pressure the bomb, {human}! Keep moving",
                "Lock our bomb first then rush theirs, {human}",
                "Group up and dive their weak side, {human}"),
            List.of(
                "Hold bomb, then push.",
                "Stick together, take nuke if open.",
                "Defend first, counter-push on picks."),
            List.of(
                "Let's keep someone on our bomb and push together, {human}!",
                "I'm good to cover you if you want to push the bomb, {human}.",
                "Stay close and trade kills, {human}—we've got this!"),
            List.of(
                "Plan is simple {human}: win our fights and arm their bomb.",
                "Follow my lead {human}, we'll crack their defense wide open.",
                "Push fast before they set up, {human}—easy."),
            List.of(
                "Hold our bomb and push together when we get a pick, {human}.",
                "Let's group up and pressure their bomb, {human}.",
                "Keep one defending and push together, {human}."))
        .toMap();
  }

  private static Map<ToneStyle, List<String>> callForHelpPools() {
    return new TonePools(
            List.of(
                "On my way {human}! Hang tight",
                "Coming right now {human}! Hold on",
                "Rotating to you {human}! Don't drop"),
            List.of("Omw, {human}.", "Coming, {human}. Hold.", "Moving to you, {human}."),
            List.of(
                "On my way {human}, hang in there!",
                "Coming to cover you right now, {human}!",
                "Hold tight {human}, I'm rotating over!"),
            List.of(
                "Hold them off two seconds {human}, cavalry's coming.",
                "Omw {human}, save one for me.",
                "Rotating over {human}, stay alive."),
            List.of(
                "On my way, {human}.", "Coming to help, {human}.", "Rotating to you now, {human}."))
        .toMap();
  }

  private static Map<ToneStyle, List<String>> otherPools() {
    return new TonePools(
            List.of("Ready when you are, {human}", "Let's make it a good one, {human}"),
            List.of("Copy, {human}.", "Ready."),
            List.of("Sounds good, {human}!", "Right with you, {human}."),
            List.of("You got it, {human}.", "Watch this, {human}."),
            List.of("Sounds good, {human}.", "Got it, {human}."))
        .toMap();
  }

  private static Map<ToneStyle, List<String>> buildTeammateSavedPools() {
    return new TonePools(
            List.of(
                "Huge save {saver}! Thought I was toast",
                "Clutch peel {saver}! You're a lifesaver",
                "TY {saver}! Bailed me out big time"),
            List.of("Thanks, {saver}.", "Good peel, {saver}.", "Owe you one, {saver}."),
            List.of(
                "Thank you so much {saver}, that was a huge save!",
                "Appreciate the bailout {saver}, I've got you next!",
                "Good save {saver}, thought I was done there!"),
            List.of(
                "Nice timing {saver}, almost had to solo them myself.",
                "Solid peel {saver}, I'll let you claim that assist.",
                "Good save {saver}, we clean those up."),
            List.of(
                "Thanks for the save, {saver}.",
                "Good peel, {saver}, appreciate it.",
                "Close one—thanks {saver}."))
        .toMap();
  }

  private static Map<ToneStyle, List<String>> buildMultiKillPools() {
    return new TonePools(
            List.of(
                "{killer} IS POPPING OFF! {streak} in a row",
                "Huge {streak}-piece from {killer}! Keep rolling",
                "{killer} just wiped {streak} of them! Let's go"),
            List.of(
                "{streak}k from {killer}. Clean.",
                "Nice {streak}, {killer}.",
                "{killer} on {streak}. Push now."),
            List.of(
                "Nice {streak} in a row, {killer}! Great fighting!",
                "{killer} is on fire—{streak} straight!",
                "Awesome {streak}-kill streak {killer}, keep it up!"),
            List.of(
                "Okay {killer}, {streak} down—leave a couple for the rest of us.",
                "Clean {streak}k {killer}, they're folding.",
                "{killer} farming them for {streak} straight."),
            List.of(
                "Nice {streak} kills in a row, {killer}.",
                "{killer} just got {streak} straight, good push.",
                "Solid {streak}k from {killer}."))
        .toMap();
  }

  private static Map<ToneStyle, List<String>> buildMegaKillPools() {
    return new TonePools(
            List.of(
                "UNSTOPPABLE {killer}! {streak} KILLS IN A ROW",
                "{killer} JUST DROPPED A {streak}-PIECE! INSANE",
                "SOMEBODY STOP {killer}! {streak} STRAIGHT"),
            List.of(
                "{killer} with {streak}. Wild.",
                "{streak} straight from {killer}.",
                "Massive {streak}k, {killer}."),
            List.of(
                "Whoa {killer}, {streak} in a row! Incredible play!",
                "{killer} is unstoppable—{streak} kills straight!",
                "What a rampage {killer}, {streak} down!"),
            List.of(
                "Alright {killer}, {streak} in a row is just unfair.",
                "Lobby's got no answer for {killer}—{streak} straight.",
                "{killer} casually putting up {streak}k."),
            List.of(
                "{killer} is on a {streak}-kill streak, huge play.",
                "Crazy {streak} in a row from {killer}.",
                "{killer} just dropped {streak} straight."))
        .toMap();
  }

  private static Map<ToneStyle, List<String>> buildFuseUrgentPools() {
    return new TonePools(
            List.of(
                "{seconds}s on {bomb}! Drop everything and defuse",
                "{bomb} blows in {seconds}s! GET ON IT",
                "HURRY! {seconds}s left on {bomb}"),
            List.of(
                "{bomb} {seconds}s. Defuse now.",
                "{seconds}s on {bomb}. Hurry.",
                "Defuse {bomb}, {seconds}s."),
            List.of(
                "Only {seconds}s left on {bomb}, everyone get to the defuse!",
                "Hurry team, {bomb} has {seconds}s left!",
                "We've got {seconds}s on {bomb}, push in together!"),
            List.of(
                "{seconds}s on {bomb}—time for a miracle defuse.",
                "Move it, {bomb} pops in {seconds}s.",
                "{seconds}s left on {bomb}, sprint!"),
            List.of(
                "{seconds}s left on {bomb}, need a defuse now.",
                "{bomb} is at {seconds}s, rush the defuse.",
                "Only {seconds}s left on {bomb}, get on it."))
        .toMap();
  }
}
