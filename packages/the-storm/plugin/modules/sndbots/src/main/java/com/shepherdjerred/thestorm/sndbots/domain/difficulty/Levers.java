package com.shepherdjerred.thestorm.sndbots.domain.difficulty;

import java.util.EnumMap;
import java.util.Map;

/**
 * A full set of lever values for one bot in one match. A fair bot's values are inside each lever's
 * human-like range; a bot with superhuman reflexes may play any value up to the lever's {@link
 * Lever#cheatLimit()}.
 *
 * @param reactionMs reaction delay in milliseconds, 150..450 (50 cheating)
 * @param aimErrorDeg aim error standard deviation in degrees, 0.5..6 (0.05 cheating)
 * @param turnRateDegPerTick the most the view turns per tick, 8..45 (180 cheating)
 * @param cps melee clicks per second, 5..12 (20 cheating)
 * @param predictionQuality motion prediction, 0..1
 * @param decisionTemperature softmax temperature, 0.05..1 (0.01 cheating)
 * @param awarenessRadius notice distance in blocks, 24..64 (96 cheating)
 * @param coordination teammate information sharing, 0..1
 * @param technique mechanical polish, 0..1
 * @param aggression willingness to fight, 0..1
 * @param superhuman whether the values may pass the human-like range up to the cheat limits
 */
public record Levers(
    double reactionMs,
    double aimErrorDeg,
    double turnRateDegPerTick,
    double cps,
    double predictionQuality,
    double decisionTemperature,
    double awarenessRadius,
    double coordination,
    double technique,
    double aggression,
    boolean superhuman) {

  /** Milliseconds per server tick. */
  public static final double MS_PER_TICK = 50;

  public Levers {
    check(Lever.REACTION_MS, reactionMs, superhuman);
    check(Lever.AIM_ERROR_DEG, aimErrorDeg, superhuman);
    check(Lever.TURN_RATE_DEG_PER_TICK, turnRateDegPerTick, superhuman);
    check(Lever.CPS, cps, superhuman);
    check(Lever.PREDICTION_QUALITY, predictionQuality, superhuman);
    check(Lever.DECISION_TEMPERATURE, decisionTemperature, superhuman);
    check(Lever.AWARENESS_RADIUS, awarenessRadius, superhuman);
    check(Lever.COORDINATION, coordination, superhuman);
    check(Lever.TECHNIQUE, technique, superhuman);
    check(Lever.AGGRESSION, aggression, superhuman);
  }

  private static void check(Lever lever, double value, boolean superhuman) {
    if (superhuman) {
      lever.checkCheating(value);
    } else {
      lever.check(value);
    }
  }

  /** A fair bot's levers from a complete map; a missing lever is an error. */
  public static Levers of(Map<Lever, Double> values) {
    return of(values, false);
  }

  /** Levers from a complete map, superhuman or fair; a missing lever is an error. */
  public static Levers of(Map<Lever, Double> values, boolean superhuman) {
    return new Levers(
        require(values, Lever.REACTION_MS),
        require(values, Lever.AIM_ERROR_DEG),
        require(values, Lever.TURN_RATE_DEG_PER_TICK),
        require(values, Lever.CPS),
        require(values, Lever.PREDICTION_QUALITY),
        require(values, Lever.DECISION_TEMPERATURE),
        require(values, Lever.AWARENESS_RADIUS),
        require(values, Lever.COORDINATION),
        require(values, Lever.TECHNIQUE),
        require(values, Lever.AGGRESSION),
        superhuman);
  }

  private static double require(Map<Lever, Double> values, Lever lever) {
    var value = values.get(lever);
    if (value == null) {
      throw new IllegalArgumentException("missing lever: " + lever.key());
    }
    return value;
  }

  public double get(Lever lever) {
    return switch (lever) {
      case REACTION_MS -> reactionMs;
      case AIM_ERROR_DEG -> aimErrorDeg;
      case TURN_RATE_DEG_PER_TICK -> turnRateDegPerTick;
      case CPS -> cps;
      case PREDICTION_QUALITY -> predictionQuality;
      case DECISION_TEMPERATURE -> decisionTemperature;
      case AWARENESS_RADIUS -> awarenessRadius;
      case COORDINATION -> coordination;
      case TECHNIQUE -> technique;
      case AGGRESSION -> aggression;
    };
  }

  public Map<Lever, Double> asMap() {
    var map = new EnumMap<Lever, Double>(Lever.class);
    for (var lever : Lever.values()) {
      map.put(lever, get(lever));
    }
    return map;
  }

  /** The reaction delay in whole ticks, at least one. */
  public int reactionTicks() {
    return Math.max(1, (int) Math.round(reactionMs / MS_PER_TICK));
  }

  /** The shortest allowed gap between melee clicks, in ticks (fractional). */
  public double minClickGapTicks() {
    return 20.0 / cps;
  }

  /** These levers with {@code lever} at {@code value}, which must be legal for them. */
  public Levers with(Lever lever, double value) {
    var map = asMap();
    map.put(lever, value);
    return of(map, superhuman);
  }
}
