package com.shepherdjerred.thestorm.sndbots.adapter.content;

import com.shepherdjerred.thestorm.sndbots.app.Governor;
import com.shepherdjerred.thestorm.sndbots.app.ThinkRates;
import com.shepherdjerred.thestorm.sndbots.domain.bond.BondSettings;
import com.shepherdjerred.thestorm.sndbots.domain.chat.ChatSettings;
import com.shepherdjerred.thestorm.sndbots.domain.difficulty.Lever;
import com.shepherdjerred.thestorm.sndbots.domain.personality.Lines;
import com.shepherdjerred.thestorm.sndbots.domain.personality.Voice;
import com.shepherdjerred.thestorm.sndbots.domain.reflex.MovementMotor;
import com.shepherdjerred.thestorm.sndbots.domain.world.Kit;
import java.time.Duration;
import java.util.Arrays;
import java.util.EnumSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;

/**
 * {@code sndbots.yml}: the think rates, the governor thresholds, the lever curves (pinned to the
 * code so the file documents them and the module refuses a file that disagrees), the kits bots may
 * draft, the line-of-sight ray budget, trace recording and bot chat.
 *
 * @param think how often each think layer runs
 * @param governor when the governor steps in
 * @param levers the lever curve table, pinned
 * @param draft which kits bots may be given
 * @param awareness the ray budget per think job
 * @param traces decision trace recording
 * @param chat what bots say in the match world
 * @param bonding bot-player bonding settings and rollout flag cadence
 * @param cheats what the host's bot cheats do
 */
public record SndBotsConfig(
    Think think,
    GovernorSettings governor,
    Map<String, LeverCurve> levers,
    Draft draft,
    Awareness awareness,
    Traces traces,
    Chat chat,
    Bonding bonding,
    Cheats cheats) {

  public SndBotsConfig {
    levers = Map.copyOf(levers);
    for (var lever : Lever.values()) {
      var curve = levers.get(lever.key());
      if (curve == null) {
        throw new IllegalArgumentException("levers is missing " + lever.key());
      }
      curve.pin(lever);
    }
    for (var key : levers.keySet()) {
      Lever.byKey(key);
    }
    // Builds the chat and bonding settings once so a bad section fails at load.
    var _ = chat.toSettings();
    var _ = bonding.toSettings();
  }

  /**
   * Think rates, in ticks.
   *
   * @param perceptionEveryTicks ticks between perception passes per bot
   * @param tacticsEveryTicks ticks between think steps per bot
   * @param teamEveryTicks ticks between team steps per team
   * @param maxDecisionAgeTicks a decision from a snapshot older than this is stale
   */
  public record Think(
      int perceptionEveryTicks,
      int tacticsEveryTicks,
      int teamEveryTicks,
      int maxDecisionAgeTicks) {}

  /**
   * The governor thresholds; see {@link Governor}.
   *
   * @param level1Mspt the p95 tick time that enters level 1, milliseconds
   * @param level2Mspt the p95 tick time that enters level 2, milliseconds
   * @param botSectionMs the bot section time that enters level 1, milliseconds
   * @param recoverMspt the p95 tick time below which a level is left, milliseconds
   * @param recoverBotMs the bot section time below which a level is left, milliseconds
   * @param sustainSamples how many ticks in a row a condition must hold
   * @param isolationRadius bots with no human this close reflex every other tick at level 1
   * @param level2DraftReduction how many fewer bots the next match drafts at level 2
   */
  public record GovernorSettings(
      double level1Mspt,
      double level2Mspt,
      double botSectionMs,
      double recoverMspt,
      double recoverBotMs,
      int sustainSamples,
      double isolationRadius,
      int level2DraftReduction) {

    public Governor.Settings toSettings() {
      return new Governor.Settings(
          level1Mspt,
          level2Mspt,
          botSectionMs,
          recoverMspt,
          recoverBotMs,
          sustainSamples,
          isolationRadius,
          level2DraftReduction);
    }
  }

  /**
   * One lever's curve, pinned to {@link Lever}.
   *
   * @param min the weak end of the range for lower-is-better levers, else the strong end
   * @param max the other end
   * @param exponent how the lever responds to skill
   * @param lowerIsBetter whether a smaller value is stronger
   * @param cheatLimit the value superhuman reflexes reach at the strong end
   */
  public record LeverCurve(
      double min, double max, double exponent, boolean lowerIsBetter, double cheatLimit) {

    void pin(Lever lever) {
      if (min != lever.min()
          || max != lever.max()
          || exponent != lever.curveExponent()
          || lowerIsBetter != lever.lowerIsBetter()
          || cheatLimit != lever.cheatLimit()) {
        throw new IllegalArgumentException(
            lever.key()
                + " is pinned to the code: min "
                + lever.min()
                + ", max "
                + lever.max()
                + ", exponent "
                + lever.curveExponent()
                + ", lowerIsBetter "
                + lever.lowerIsBetter()
                + ", cheatLimit "
                + lever.cheatLimit());
      }
    }
  }

  /**
   * The bot cheats a lobby host may turn on (managed flag {@code
   * the-storm-snd-bot-cheats-enabled}). Superhuman reflexes use each lever's {@code cheatLimit};
   * wallhacks and no human helpers have nothing to tune.
   *
   * @param statBuffs what the stat buffs cheat gives a cheating bot
   */
  public record Cheats(StatBuffs statBuffs) {}

  /**
   * The stat buffs of a cheating bot.
   *
   * @param damageDealtMultiplier its weapon hits deal this much more, 1..2
   * @param damageTakenMultiplier it takes this share of incoming damage, 0.5..1
   * @param speedAmplifier it moves as fast as Speed at this amplifier makes a player, 0..4
   * @param bowFullDrawTicks its bow reaches full draw in this many ticks instead of 20, 1..20
   */
  public record StatBuffs(
      double damageDealtMultiplier,
      double damageTakenMultiplier,
      int speedAmplifier,
      int bowFullDrawTicks) {

    public StatBuffs {
      if (!(damageDealtMultiplier >= 1 && damageDealtMultiplier <= 2)) {
        throw new IllegalArgumentException(
            "cheats.statBuffs.damageDealtMultiplier must be 1..2: " + damageDealtMultiplier);
      }
      if (!(damageTakenMultiplier >= 0.5 && damageTakenMultiplier <= 1)) {
        throw new IllegalArgumentException(
            "cheats.statBuffs.damageTakenMultiplier must be 0.5..1: " + damageTakenMultiplier);
      }
      if (speedAmplifier < 0 || speedAmplifier > 4) {
        throw new IllegalArgumentException(
            "cheats.statBuffs.speedAmplifier must be 0..4: " + speedAmplifier);
      }
      if (bowFullDrawTicks < 1 || bowFullDrawTicks > 20) {
        throw new IllegalArgumentException(
            "cheats.statBuffs.bowFullDrawTicks must be 1..20: " + bowFullDrawTicks);
      }
    }

    /** How much faster than a player a buffed bot moves. */
    public double pace() {
      return MovementMotor.speedPace(speedAmplifier);
    }
  }

  /**
   * What the director may hand out.
   *
   * @param kits the kit ids rwf ships that bots may be given, lower-case
   * @param rangedShare the share of drafted bots expected to play a bow or crossbow kit; a draft
   *     whose personalities lean less ranged has its bow kits weighted up until it reaches this,
   *     and one already at or above it is left alone
   */
  public record Draft(List<String> kits, double rangedShare) {

    private static final Pattern KIT = Pattern.compile("[a-z][a-z0-9-]*");

    public Draft {
      kits = List.copyOf(kits);
      if (kits.isEmpty()) {
        throw new IllegalArgumentException("draft.kits must name at least one kit");
      }
      if (!(rangedShare >= 0 && rangedShare < 1)) {
        throw new IllegalArgumentException("draft.rangedShare must be in [0, 1): " + rangedShare);
      }
      for (var kit : kits) {
        if (!KIT.matcher(kit).matches()) {
          throw new IllegalArgumentException("kit ids are lower-case: " + kit);
        }
        if (Kit.known(kit).isEmpty()) {
          throw new IllegalArgumentException(
              "draft.kits names "
                  + kit
                  + ", which bots cannot play; known kits: "
                  + Arrays.stream(Kit.values()).map(Kit::id).toList());
        }
      }
    }

    public Set<Kit> availableKits() {
      var set = EnumSet.noneOf(Kit.class);
      for (var kit : kits) {
        set.add(Kit.known(kit).orElseThrow());
      }
      return set;
    }
  }

  /**
   * Perception cost.
   *
   * @param losRayBudgetPerThink the most line-of-sight rays one think job casts
   */
  public record Awareness(int losRayBudgetPerThink) {}

  /**
   * Decision trace recording.
   *
   * @param enabled whether traces are written
   * @param directory the folder under the plugin data folder, one plain name
   * @param queueCapacity how many trace lines may wait for the writer before new ones are dropped
   */
  public record Traces(boolean enabled, String directory, int queueCapacity) {

    private static final Pattern DIRECTORY = Pattern.compile("[A-Za-z0-9_-]+");

    public Traces {
      if (!DIRECTORY.matcher(directory).matches()) {
        throw new IllegalArgumentException("directory must be one plain folder name: " + directory);
      }
      if (queueCapacity < 1) {
        throw new IllegalArgumentException("queueCapacity must be positive");
      }
    }
  }

  /**
   * Bot chat in the match world; also gated by the managed flag {@code
   * the-storm-rwfbots-chat-enabled}.
   *
   * @param enabled whether bots talk at all; when false the flag is never evaluated
   * @param flagRefreshSeconds how often the flag is evaluated again
   * @param chances the base chance, 0..1, a bot speaks at each moment
   * @param verbosity the factor each personality verbosity applies to every chance
   * @param rivalBoost the factor, 1..4, for a line aimed at a rival or a grudge
   * @param botCooldownSeconds the least time between two lines by one bot
   * @param windowSeconds the span the global line budget covers
   * @param maxLinesPerWindow the most lines all bots together say within one window
   * @param minGapMillis the least time between any two lines
   * @param reactionMinMillis the shortest delay between a moment and its line
   * @param reactionMaxMillis the longest delay between a moment and its line
   * @param maxDelayMillis a line the rate limit would push later than this is dropped
   * @param recentDeathSeconds how long after dying a bot may still speak
   * @param tauntEverySeconds the mean time between idle taunt chances
   */
  public record Chat(
      boolean enabled,
      int flagRefreshSeconds,
      Chances chances,
      VerbosityFactors verbosity,
      double rivalBoost,
      int botCooldownSeconds,
      int windowSeconds,
      int maxLinesPerWindow,
      int minGapMillis,
      int reactionMinMillis,
      int reactionMaxMillis,
      int maxDelayMillis,
      int recentDeathSeconds,
      int tauntEverySeconds) {

    public Chat {
      if (flagRefreshSeconds < 1) {
        throw new IllegalArgumentException("chat.flagRefreshSeconds must be at least 1");
      }
    }

    public ChatSettings toSettings() {
      return new ChatSettings(
          chances.byMoment(),
          verbosity.byLevel(),
          rivalBoost,
          Duration.ofSeconds(botCooldownSeconds),
          Duration.ofSeconds(windowSeconds),
          maxLinesPerWindow,
          Duration.ofMillis(minGapMillis),
          Duration.ofMillis(reactionMinMillis),
          Duration.ofMillis(reactionMaxMillis),
          Duration.ofMillis(maxDelayMillis),
          Duration.ofSeconds(recentDeathSeconds),
          Duration.ofSeconds(tauntEverySeconds));
    }
  }

  /** The base chance, 0..1, per moment, keyed as the personality files key their line pools. */
  public record Chances(
      double greet,
      double onKill,
      double onDeath,
      double onPlant,
      double onDefuse,
      double onWin,
      double onLoss,
      double onLastAlive,
      double taunt,
      double lobby) {

    public Map<Lines.Moment, Double> byMoment() {
      return Map.of(
          Lines.Moment.GREET, greet,
          Lines.Moment.ON_KILL, onKill,
          Lines.Moment.ON_DEATH, onDeath,
          Lines.Moment.ON_PLANT, onPlant,
          Lines.Moment.ON_DEFUSE, onDefuse,
          Lines.Moment.ON_WIN, onWin,
          Lines.Moment.ON_LOSS, onLoss,
          Lines.Moment.ON_LAST_ALIVE, onLastAlive,
          Lines.Moment.TAUNT, taunt,
          Lines.Moment.LOBBY, lobby);
    }
  }

  /** The factor each personality verbosity applies to every chance. */
  public record VerbosityFactors(double quiet, double normal, double chatty) {

    public Map<Voice.Verbosity, Double> byLevel() {
      return Map.of(
          Voice.Verbosity.QUIET, quiet,
          Voice.Verbosity.NORMAL, normal,
          Voice.Verbosity.CHATTY, chatty);
    }
  }

  /**
   * Bot-player bonding; also gated by the managed flag {@code the-storm-rwfbots-bonding-enabled}.
   *
   * @param enabled whether bonding is enabled at all; when false the flag is never evaluated
   * @param flagRefreshSeconds how often the flag is evaluated again
   * @param proximityRadius distance in blocks for proximity aura, shared kill bursts and fuse bonus
   * @param standRadius distance in blocks within which allied kills count toward a shared stand
   * @param standDecaySeconds seconds without an enemy kill before an active stand seals
   * @param assistWindowSeconds seconds within which both damaging an enemy counts as an assist
   * @param saveWindowSeconds seconds within which killing a partner's attacker counts as a save
   * @param saveHealthThreshold maximum remaining HP of the saved partner to count as a clutch save
   * @param maxReturningSlots maximum returning bonded bots prioritized per match draft
   * @param maxMemoriesPerPair maximum episodic memories retained per player-personality pair
   */
  public record Bonding(
      boolean enabled,
      int flagRefreshSeconds,
      double proximityRadius,
      double standRadius,
      int standDecaySeconds,
      int assistWindowSeconds,
      int saveWindowSeconds,
      double saveHealthThreshold,
      int maxReturningSlots,
      int maxMemoriesPerPair) {

    public Bonding {
      if (flagRefreshSeconds < 1) {
        throw new IllegalArgumentException("bonding.flagRefreshSeconds must be at least 1");
      }
    }

    public BondSettings toSettings() {
      return new BondSettings(
          proximityRadius,
          standRadius,
          standDecaySeconds,
          assistWindowSeconds,
          saveWindowSeconds,
          saveHealthThreshold,
          maxReturningSlots,
          maxMemoriesPerPair);
    }
  }

  public ThinkRates thinkRates() {
    return new ThinkRates(
        think.perceptionEveryTicks(),
        think.tacticsEveryTicks(),
        think.teamEveryTicks(),
        think.maxDecisionAgeTicks(),
        awareness.losRayBudgetPerThink());
  }

  /** The kit id rwf knows {@code kit} by. */
  public static String kitId(Kit kit) {
    return kit.id();
  }
}
