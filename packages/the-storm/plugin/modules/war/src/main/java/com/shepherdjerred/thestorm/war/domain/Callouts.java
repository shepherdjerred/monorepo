package com.shepherdjerred.thestorm.war.domain;

import com.shepherdjerred.thestorm.war.domain.Task.Aim;
import com.shepherdjerred.thestorm.war.domain.Task.Job;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

/**
 * What a side's automatons call out to its players nearby: that their squad goes in, falls back,
 * goes to help or goes along with the player. Only those close enough for it to matter are told,
 * and nobody is told more than one thing every while.
 */
public final class Callouts {

  /** How many chunks off a squad still tells a player what it does. */
  private static final double EARSHOT = 3;

  /** How long a player hears nothing more after a call. */
  private static final double QUIET_SECONDS = 12;

  /** How long before a player hears the same thing about the same chunk again. */
  private static final double REPEAT_SECONDS = 45;

  /** What is called out, the most pressing first. */
  public enum Kind {
    /** A squad has lost too many and pulls back. */
    BACK,
    /** A squad goes to a chunk of its side's that is under attack. */
    HELP,
    /** A squad goes in to take a chunk. */
    PUSH,
    /** A squad goes along with the player. */
    WITH
  }

  /**
   * One thing said to one player.
   *
   * @param to the player
   * @param by the automaton who says it
   * @param kind what it is
   * @param where which way it is from the player
   */
  public record Call(UUID to, UUID by, Kind kind, Bearing where) {}

  /** Something that has just happened to a squad. */
  private record News(Kind kind, Aim aim, List<UUID> squad) {

    /** The same for what should not be said again soon. */
    Topic topic() {
      return new Topic(kind, kind == Kind.WITH ? Optional.empty() : Optional.of(aim.tile()));
    }

    /** Whether a player in {@code at} should know: those a squad goes along with, or is near. */
    boolean concerns(UUID player, Tile at) {
      return kind == Kind.WITH
          ? aim.leader().filter(player::equals).isPresent()
          : aim.tile().away(at) <= EARSHOT;
    }
  }

  private record Topic(Kind kind, Optional<Tile> tile) {}

  /** How long ago a player was told something, and each thing. */
  private static final class Ear {
    private double quiet = QUIET_SECONDS;
    private final Map<Topic, Double> heard = new HashMap<>();

    private void wait(double seconds) {
      quiet += seconds;
      heard.replaceAll((_, ago) -> ago + seconds);
      heard.values().removeIf(ago -> ago >= REPEAT_SECONDS);
    }

    private boolean open(News news) {
      return quiet >= QUIET_SECONDS && !heard.containsKey(news.topic());
    }

    private void tell(News news) {
      quiet = 0;
      heard.put(news.topic(), 0.0);
    }
  }

  private final Map<UUID, Ear> ears = new HashMap<>();
  private final Map<Integer, Aim> orders = new HashMap<>();
  private final Set<Aim> pushes = new HashSet<>();

  /** What is called out now that {@code plan} is made, {@code seconds} after the last one. */
  public List<Call> listen(Commander.Plan plan, Scene scene, double seconds) {
    var news = news(plan);
    var calls = new ArrayList<Call>();
    ears.values().forEach(ear -> ear.wait(seconds));
    scene
        .players()
        .forEach((player, at) -> {
          var ear = ears.computeIfAbsent(player, _ -> new Ear());
          news.stream()
              .filter(item -> item.concerns(player, at) && ear.open(item))
              .min(Comparator.comparing(News::kind))
              .ifPresent(item ->
                  speaker(item, at, scene)
                      .ifPresent(bot -> {
                        ear.tell(item);
                        var where = Bearing.of(at, item.aim().tile());
                        calls.add(new Call(player, bot, item.kind(), where));
                      }));
        });
    return calls;
  }

  /** Whoever of the squad is nearest to the player in {@code at}. */
  private static Optional<UUID> speaker(News news, Tile at, Scene scene) {
    var near = new HashMap<UUID, Double>();
    for (var bot : news.squad()) {
      Optional.ofNullable(scene.bots().get(bot)).ifPresent(tile -> near.put(bot, tile.away(at)));
    }
    return near.entrySet().stream()
        .min(Map.Entry.<UUID, Double>comparingByValue().thenComparing(Map.Entry.comparingByKey()))
        .map(Map.Entry::getKey);
  }

  /** What is different from the last plan. */
  private List<News> news(Commander.Plan plan) {
    var news = new ArrayList<News>();
    var going = new HashSet<Aim>();
    var next = new HashMap<Integer, Aim>();
    for (var task : plan.tasks()) {
      var aim = task.order();
      var before = Optional.ofNullable(orders.get(aim.squad()));
      // A squad that goes along with a player moves on all the time, which is no news.
      var fresh =
          aim.leader().isPresent()
              ? before.flatMap(Aim::leader).isEmpty()
              : before.filter(aim::equals).isEmpty();
      next.put(aim.squad(), aim);
      kind(task, Optional.ofNullable(plan.causes().get(aim.squad())))
          .filter(kind -> kind == Kind.PUSH ? going.add(aim) && !pushes.contains(aim) : fresh)
          .ifPresent(kind -> news.add(new News(kind, aim, task.bots())));
    }
    orders.clear();
    orders.putAll(next);
    pushes.clear();
    pushes.addAll(going);
    return news;
  }

  /** What there is to say about {@code task} when it is new. */
  private static Optional<Kind> kind(Task task, Optional<Cause> cause) {
    return switch (task.order().job()) {
      case TAKE -> task.job() == Job.TAKE ? Optional.of(Kind.PUSH) : Optional.empty();
      case HOLD -> cause.filter(Cause.ALARM::equals).map(_ -> Kind.HELP);
      case REGROUP ->
          cause.filter(why -> why == Cause.BEATEN || why == Cause.CHASED).map(_ -> Kind.BACK);
      case STAY -> task.order().leader().map(_ -> Kind.WITH);
    };
  }
}
