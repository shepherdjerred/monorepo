package com.shepherdjerred.thestorm.war.lab;

import com.shepherdjerred.thestorm.sndbots.sim.Tally;
import com.shepherdjerred.thestorm.war.domain.Side;
import com.shepherdjerred.thestorm.war.domain.War;
import java.time.Duration;
import java.util.LinkedHashMap;
import java.util.Map;

/**
 * How a battle went. Everything but {@link Pace} is the same every time a seed is fought.
 *
 * @param outcome who won and when
 * @param losses how many automatons fell, and what the rest did
 * @param bots how well they got about
 * @param pace how long it took to work out
 */
record Scorecard(Outcome outcome, Losses losses, Tally bots, Pace pace) {

  private static final int TICKS_PER_SECOND = 20;

  /**
   * How it ended.
   *
   * @param ending why it was over
   * @param seconds how long it was fought
   * @param captured how many times attackers took a chunk
   * @param teamwork how well the squads kept together
   */
  record Outcome(War.Ending ending, double seconds, int captured, Teamwork teamwork) {}

  record Losses(int attackers, int defenders, Toil toil) {}

  /** Real time spent: all of it, and the part of it that was planning. */
  record Pace(Duration all, Duration thinking) {}

  /** What a replay shows, the same for the same seed. */
  Map<String, Object> scores() {
    var scores = new LinkedHashMap<String, Object>();
    var won = outcome.ending().winner() == Side.ATTACKERS;
    scores.put("Ending", outcome.ending().name());
    scores.put(won ? "Time to win (s)" : "Fought for (s)", round(outcome.seconds()));
    scores.put("Chunks a minute", round(outcome.captured() * 60 / outcome.seconds()));
    scores.put(
        "Stuck (bot-seconds)", round((double) bots.trouble().stuckTicks() / TICKS_PER_SECOND));
    scores.put("Froze 8 s", bots.trouble().frozen());
    scores.put("Would-be rescues", bots.trouble().rescued().size());
    scores.put("Walked / shortest", round(detour()));
    scores.put("Near their posts (%)", round(100 * near()));
    var ways = bots.ways();
    scores.put("Searches a second", round(ways.searches() / outcome.seconds()));
    scores.put("Kept the map's way", ways.kept() + " of " + (ways.kept() + ways.led()));
    scores.put("Attackers lost", losses.attackers());
    scores.put("Defenders lost", losses.defenders());
    scores.put("Stuck (%)", round(100 * stuckShare()));
    scores.put("Dug", losses.toil().dug());
    scores.put("Built", losses.toil().built());
    scores.put("Needlessly", losses.toil().needless());
    scores.putAll(outcome.teamwork().scores());
    return scores;
  }

  /** The share of automatons' time alive they were stuck for. */
  double stuckShare() {
    var alive = losses.toil().alive();
    return alive > 0 ? bots.trouble().stuckTicks() / (alive * TICKS_PER_SECOND) : 0;
  }

  /** How many blocks were walked for each that had to be. */
  double detour() {
    var way = bots.mileage();
    return way.shortest() > 0 ? way.walked() / way.shortest() : 1;
  }

  /** The share of their time automatons spent about where they were sent. */
  double near() {
    var way = bots.mileage();
    return way.sentTicks() > 0 ? (double) way.nearTicks() / way.sentTicks() : 1;
  }

  /** How many times faster than a server it ran. */
  double speed() {
    return outcome.seconds() / (pace.all().toNanos() / 1e9);
  }

  static double round(double value) {
    return Math.round(value * 100) / 100.0;
  }
}
