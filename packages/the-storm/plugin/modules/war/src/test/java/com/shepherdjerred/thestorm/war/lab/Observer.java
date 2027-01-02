package com.shepherdjerred.thestorm.war.lab;

import com.shepherdjerred.thestorm.war.domain.Cause;
import com.shepherdjerred.thestorm.war.domain.Commander;
import com.shepherdjerred.thestorm.war.domain.Scene;
import com.shepherdjerred.thestorm.war.domain.Side;
import com.shepherdjerred.thestorm.war.domain.Task;
import com.shepherdjerred.thestorm.war.domain.Task.Aim;
import com.shepherdjerred.thestorm.war.domain.Task.Job;
import com.shepherdjerred.thestorm.war.domain.Tile;
import com.shepherdjerred.thestorm.war.domain.WarConfig;
import java.util.ArrayList;
import java.util.EnumMap;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;

/** Watches one side's squads, and notes what {@link Teamwork} adds up. */
final class Observer {

  /** How long it takes new orders to reach everybody, and so how long a push may go on. */
  private static final double GRACE_SECONDS = 2.5;

  /** Some of a squad on their way into one chunk. */
  private static final class Push {
    private final List<UUID> bots;
    private final Map<UUID, Double> entered = new HashMap<>();
    private double weak;

    private Push(List<UUID> bots) {
      this.bots = bots;
    }
  }

  private record Goal(int squad, Tile tile) {}

  private final Side side;
  private final WarConfig.Squads rules;
  private final Map<UUID, Aim> orders = new HashMap<>();
  private final List<Double> gaps = new ArrayList<>();
  private Map<Goal, Push> pushes = new HashMap<>();
  private int newest;
  private int pushed;
  private int feeding;
  private final Map<Cause, Integer> changes = new EnumMap<>(Cause.class);
  private double minutes;

  Observer(Side side, WarConfig.Squads rules) {
    this.side = side;
    this.rules = rules;
  }

  /** What came of it all. */
  Teamwork.Notes notes() {
    pushes.values().forEach(this::close);
    pushes = new HashMap<>();
    return new Teamwork.Notes(
        List.copyOf(gaps),
        new Teamwork.Pushes(pushed, feeding),
        new Teamwork.Changes(Map.copyOf(changes), minutes));
  }

  void watch(Commander.Plan plan, Scene scene, double now) {
    var tasks = plan.tasks();
    var going = new HashMap<Goal, Push>();
    for (var task : tasks) {
      if (task.job() == Job.TAKE) {
        var goal = new Goal(task.order().squad(), task.tile());
        var push = pushes.remove(goal);
        if (push == null) {
          push = new Push(task.bots());
          pushed++;
        }
        going.put(goal, push);
        enter(push, goal.tile(), scene, now);
      }
      // Whoever goes along with a player has no orders but theirs.
      if (task.job() == Job.STAY) continue;
      for (var bot : task.bots()) {
        if (scene.bots().containsKey(bot)) told(bot, task.order(), plan);
      }
    }
    for (var task : tasks) newest = Math.max(newest, task.order().squad());
    pushes.values().forEach(this::close);
    pushes = going;
    going.forEach((goal, push) -> weigh(goal, push, tasks, scene));
  }

  private static void enter(Push push, Tile tile, Scene scene, double now) {
    for (var bot : push.bots) {
      if (tile.equals(scene.bots().get(bot))) push.entered.putIfAbsent(bot, now);
    }
  }

  private void close(Push push) {
    if (push.entered.size() < 2) return;
    var times = push.entered.values().stream().mapToDouble(Double::doubleValue).summaryStatistics();
    gaps.add(times.getMax() - times.getMin());
  }

  /** Counts a push once if it goes on with under half a squad. */
  private void weigh(Goal goal, Push push, List<Task> tasks, Scene scene) {
    var going =
        tasks.stream()
            .filter(task -> task.job() == Job.TAKE && task.order().squad() == goal.squad())
            .flatMap(task -> task.bots().stream())
            .filter(scene.bots()::containsKey)
            .count();
    var whole = Math.min(rules.size(), scene.war().army(side).left());
    if (going * 2 >= whole) {
      push.weak = 0;
      return;
    }
    var before = push.weak;
    push.weak += WarLab.STEP_SECONDS;
    if (before < GRACE_SECONDS && push.weak >= GRACE_SECONDS) feeding++;
  }

  private void told(UUID bot, Aim aim, Commander.Plan plan) {
    minutes += WarLab.STEP_SECONDS / 60;
    var before = orders.put(bot, aim);
    if (before == null || (before.job() == aim.job() && before.tile().equals(aim.tile()))) return;
    var why = Optional.ofNullable(plan.causes().get(aim.squad())).orElse(Cause.MERGED);
    if (before.squad() != aim.squad()) why = aim.squad() > newest ? Cause.SPLIT : Cause.MERGED;
    changes.merge(why, 1, Integer::sum);
  }
}
