package com.shepherdjerred.thestorm.snd.adapter.paper;

import com.shepherdjerred.thestorm.snd.app.BotCheats;
import com.shepherdjerred.thestorm.snd.app.BotDifficulty;
import com.shepherdjerred.thestorm.snd.app.BotDraftRequest;
import com.shepherdjerred.thestorm.snd.domain.map.MapDefinition;
import com.shepherdjerred.thestorm.snd.domain.match.Ballot;
import com.shepherdjerred.thestorm.snd.domain.match.Phase;
import java.time.Duration;
import java.util.Optional;
import java.util.OptionalInt;

/** Drafts a round's population under its frozen settings and explains the pending arrivals. */
final class BotPopulation {
  private final MatchRunner runner;
  private final Bots bots;
  private final BotArrivals arrivals;
  private final SndAnalytics product;
  private final int maximum;
  private int drafted;
  private Optional<BotDifficulty> tier = Optional.empty();
  private BotCheats cheats = BotCheats.NONE;

  /**
   * What the population drafts with.
   *
   * @param bots the bot module's roster
   * @param arrivals the scheduled walk-ins
   * @param product where the drafted tier is reported
   * @param maximum the most combatants a match admits
   */
  record Parts(Bots bots, BotArrivals arrivals, SndAnalytics product, int maximum) {}

  BotPopulation(MatchRunner runner, Parts parts) {
    this.runner = runner;
    this.bots = parts.bots();
    this.arrivals = parts.arrivals();
    this.product = parts.product();
    this.maximum = parts.maximum();
  }

  void draft(MapDefinition map, OptionalInt showcase) {
    var match = runner.match();
    runner.experiences().freeze(match.matchId(), match.seed());
    var target = runner.lobbySizes().draft(map, showcase);
    runner.session().lock();
    var options = runner.session().current();
    var configured = runner.features().hostSettings() && showcase.isEmpty();
    var present = configured ? runner.humans() : match.members().size();
    var existingBots = match.members().size() - runner.humans();
    var desired = options.botsFor(target, present, maximum);
    var count = configured ? Math.max(0, desired - existingBots) : desired;
    var difficulty =
        configured ? Optional.of(options.difficulty()) : Optional.<BotDifficulty>empty();
    var frozen = configured && runner.features().botCheats() ? options.cheats() : BotCheats.NONE;
    var added = bots.fill(new BotDraftRequest(match.matchId(), count, difficulty, frozen));
    drafted = existingBots + added.size();
    tier = difficulty;
    cheats = frozen;
    product.botsDrafted(difficulty, frozen);
    var now = runner.now();
    arrivals.schedule(added, match.seed(), now, RunnerRules.arrivalBudget(match, now));
  }

  void reset() {
    drafted = 0;
    tier = Optional.empty();
    cheats = BotCheats.NONE;
  }

  /** Tells every human at the start of a round played with bot cheats which ones are on. */
  void announceCheats() {
    var active = cheats();
    if (!active.any()) return;
    var line =
        "Bot cheats this round: "
            + Texts.cheatList(active)
            + ". Bots on teams without a human cheat; if every team has one, every bot does.";
    runner.humanEntities().forEach(player -> Texts.info(player, line));
  }

  /**
   * The cheats this round's bots play with: the frozen draft's once drafted, else the host's
   * selection while host settings and bot cheats are on.
   */
  BotCheats cheats() {
    if (tier.isPresent() || drafted > 0) return cheats;
    return runner.features().hostSettings() && runner.features().botCheats() && !runner.showcase()
        ? runner.session().current().cheats()
        : BotCheats.NONE;
  }

  /**
   * The tier this round's bots play at: the frozen draft's once drafted, else the host's selection
   * while host settings are on.
   */
  Optional<BotDifficulty> tier() {
    if (tier.isPresent() || drafted > 0) return tier;
    return runner.features().hostSettings() && !runner.showcase()
        ? Optional.of(runner.session().current().difficulty())
        : Optional.empty();
  }

  /** Separates the bots' population from their tier in {@link #status()}. */
  static final String TIER_SEPARATOR = " · ";

  String status() {
    var settings = runner.session().current();
    if (settings.count().isPresent() && settings.count().getAsInt() == 0) return "Bots off";
    if (bots.roster().isEmpty()) return "Bots unavailable";
    var line = population();
    return tier().map(level -> line + TIER_SEPARATOR + level.displayName()).orElse(line);
  }

  private String population() {
    if (arrivals.size() > 0) {
      var seconds =
          arrivals.nextIn(runner.now()).map(delay -> (delay.toMillis() + 999) / 1000).orElseThrow();
      return "Bots joining: " + arrivals.size() + " (next in " + seconds + "s)";
    }
    if (drafted > 0) return "Bots ready: " + drafted;
    var match = runner.match();
    if (match.map().isEmpty()) {
      if (match.ballot().filter(Ballot::closed).isPresent()) return "Bots wait for map loading";
      if (match.phase() instanceof Phase.Countdown countdown) {
        var delay =
            Duration.between(runner.now(), countdown.startsAt().minus(match.settings().voteLead()));
        var seconds = Math.max(0, (delay.toMillis() + 999) / 1000);
        return "Bots join after voting closes in " + seconds + "s";
      }
      return "Bots join after the map vote";
    }
    return "No bots available for this round";
  }
}
