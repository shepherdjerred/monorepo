package com.shepherdjerred.thestorm.war.domain;

import com.shepherdjerred.thestorm.war.domain.Prospects.Prospect;
import com.shepherdjerred.thestorm.war.domain.Task.Aim;
import com.shepherdjerred.thestorm.war.domain.Task.Job;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.stream.Collectors;
import java.util.stream.Stream;

/**
 * Hands out what there is to do once. Squads that have an order keep it, unless there is a reason
 * among {@link Cause} to call them away; those without one get the best of what is left.
 */
final class Dispatch {

  /** How much better another chunk must be for a squad on its way to one to turn round. */
  private static final double STICKY = 3;

  /** What sending a second squad after the first is worth. */
  private static final double CONCENTRATE = 4;

  private final Side side;
  private final List<Squad> squads;
  private final Prospects prospects;
  private final Scene scene;
  private final List<Prospect> ideas;
  private final Map<Tile, Integer> sent = new HashMap<>();
  private int takes;

  /**
   * @param squads all of the side's squads
   * @param prospects what there is to do
   */
  Dispatch(Side side, List<Squad> squads, Prospects prospects, Scene scene) {
    this.side = side;
    this.squads = squads;
    this.prospects = prospects;
    this.scene = scene;
    ideas = prospects.all(squads.size());
    takes = prospects.takes(squads.size());
  }

  private record Choice(Squad squad, Prospect idea, double score, Cause cause) {}

  /** Gives every squad something to do, and returns those there is nothing for. */
  List<Squad> run() {
    var busy = new ArrayList<Squad>();
    var free = new ArrayList<Squad>();
    for (var squad : squads) {
      if (squad.aim().isEmpty()) {
        free.add(squad);
      } else if (!squad.does(Job.REGROUP)) {
        count(squad.aim().orElseThrow(), 1);
        if (squad.does(Job.HOLD) || squad.gathering()) busy.add(squad);
      }
    }
    hand(busy, true);
    hand(free, false);
    return free;
  }

  /** Hands the best idea to the best squad for it, until none of {@code waiting} wants any. */
  private void hand(List<Squad> waiting, boolean busy) {
    while (true) {
      var best =
          waiting.stream()
              .flatMap(squad -> open().flatMap(idea -> choice(squad, idea, busy).stream()))
              .filter(choice -> Double.isFinite(choice.score()))
              .max(Comparator.comparingDouble(Choice::score));
      if (best.isEmpty()) return;
      var choice = best.orElseThrow();
      waiting.remove(choice.squad());
      choice.squad().aim().ifPresent(aim -> count(aim, -1));
      give(choice);
      count(new Aim(choice.squad().id(), choice.idea().job(), choice.idea().tile()), 1);
    }
  }

  private Optional<Choice> choice(Squad squad, Prospect idea, boolean busy) {
    var score = score(squad, idea);
    return (busy ? reason(squad, idea, score) : Optional.of(squad.why()))
        .map(cause -> new Choice(squad, idea, score, cause));
  }

  /** What calls {@code squad} away from its order to {@code idea}, if anything does. */
  private Optional<Cause> reason(Squad squad, Prospect idea, double score) {
    var tile = squad.aim().orElseThrow().tile();
    if (idea.tile().equals(tile)) return Optional.empty();
    if (idea.job() == Job.HOLD) {
      var away = squad.does(Job.HOLD) ? squad.calm() : side == Side.DEFENDERS;
      return away && prospects.attacked(idea.tile()) ? Optional.of(Cause.ALARM) : Optional.empty();
    }
    if (squad.does(Job.HOLD)) {
      var spare = side == Side.ATTACKERS && squad.calm();
      return spare ? Optional.of(Cause.REPELLED) : Optional.empty();
    }
    return better(squad, tile, score) ? Optional.of(Cause.BETTER) : Optional.empty();
  }

  private boolean better(Squad squad, Tile tile, double score) {
    return ideas.stream()
        .filter(idea -> idea.job() == Job.TAKE && idea.tile().equals(tile))
        .allMatch(idea -> score > score(squad, idea) + STICKY);
  }

  private Stream<Prospect> open() {
    return ideas.stream()
        .filter(idea -> idea.job() != Job.TAKE || takes > 0)
        .filter(idea -> at(idea.tile()) < idea.room());
  }

  private int at(Tile tile) {
    return sent.getOrDefault(tile, 0);
  }

  private void count(Aim aim, int squads) {
    sent.merge(aim.tile(), squads, Integer::sum);
    if (aim.job() == Job.TAKE) takes -= squads;
  }

  private double score(Squad squad, Prospect idea) {
    var own = squad.aim().filter(aim -> aim.tile().equals(idea.tile())).isPresent() ? 1 : 0;
    return idea.worth()
        - prospects.walk(squad.where(scene), idea.tile())
        + (idea.job() == Job.TAKE && at(idea.tile()) > own ? CONCENTRATE : 0);
  }

  private void give(Choice choice) {
    var squad = choice.squad();
    var tile = choice.idea().tile();
    var order = new Aim(squad.id(), choice.idea().job(), tile);
    if (order.job() != Job.TAKE) {
      squad.order(order, tile, choice.cause());
      return;
    }
    var from = squad.where(scene);
    var at = prospects.beside(tile, from, gathering(squad, tile)).or(() -> from).orElse(tile);
    squad.order(order, at, choice.cause());
  }

  /** Where other squads gather to take {@code tile}. */
  private Set<Tile> gathering(Squad squad, Tile tile) {
    return squads.stream()
        .filter(other -> !other.equals(squad))
        .filter(other -> other.aim().filter(aim -> aim.tile().equals(tile)).isPresent())
        .flatMap(other -> other.rally().stream())
        .collect(Collectors.toUnmodifiableSet());
  }
}
