package com.shepherdjerred.thestorm.landmarks.adapter.paper.boss;

import com.shepherdjerred.thestorm.core.boss.AbilityClock;
import com.shepherdjerred.thestorm.landmarks.adapter.paper.scene.Champion;
import com.shepherdjerred.thestorm.landmarks.adapter.paper.scene.Scene;
import com.shepherdjerred.thestorm.landmarks.adapter.paper.scene.Stage;
import com.shepherdjerred.thestorm.landmarks.adapter.paper.scene.Texts;
import com.shepherdjerred.thestorm.landmarks.domain.LandmarksCopy;
import com.shepherdjerred.thestorm.landmarks.domain.Spot;
import com.shepherdjerred.thestorm.landmarks.domain.step.Boss;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import net.kyori.adventure.bossbar.BossBar;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.Material;
import org.bukkit.Particle;
import org.bukkit.Sound;
import org.bukkit.entity.EntityType;

/** A boss and its moves. Never more than one move at a time asks players to watch it. */
public final class BossStage implements Stage {
  private final Boss rules;
  private final Scene scene;
  private final Champion champion;
  private final Map<Boss.Move, Act> acts = new LinkedHashMap<>();
  private AbilityClock<Boss.Move> clock;
  private boolean fresh;

  public BossStage(Boss rules, Scene scene) {
    this.rules = rules;
    this.scene = scene;
    for (var move : rules.moves()) acts.put(move, act(move));
    var foe = rules.foe();
    var look =
        new Champion.Look(
            Texts.MOBS.of(foe.name()),
            EntityType.valueOf(foe.entity()),
            Material.valueOf(foe.wears()),
            foe.body());
    champion = new Champion(rules.ground(), scene, look, new Fight());
    clock = clock();
  }

  private Act act(Boss.Move move) {
    return switch (move) {
      case Boss.Rings rings -> new RingsAct(rings, rules.ground(), scene);
      case Boss.Shove shove -> new ShoveAct(shove, scene);
      case Boss.Freeze freeze -> new FreezeAct(freeze, rules.ground(), scene);
      case Boss.Call call -> new CallAct(call, rules.ground(), scene);
    };
  }

  private AbilityClock<Boss.Move> clock() {
    return AbilityClock.start(List.copyOf(acts.keySet()), Boss.Move::every, scene.now());
  }

  private final class Fight implements Champion.Fight {
    @Override
    public double passes() {
      if (!shielded()) return 1;
      champion.place().ifPresent(at -> scene.sound(at, Sound.ITEM_SHIELD_BLOCK, 0.7F));
      return 0;
    }

    @Override
    public void gathers() {
      scene.title(Texts.STEPS.of(rules.id()), LandmarksCopy.bossGathers());
    }

    @Override
    public void appears() {
      clock = clock();
      fresh = true;
      scene.title(Texts.STEPS.of(rules.id()), Texts.STEP_HINTS.of(rules.id()));
    }
  }

  private boolean shielded() {
    return acts.values().stream().anyMatch(Act::shields);
  }

  @Override
  public void tick() {
    var at = champion.tick();
    if (at.isEmpty()) {
      if (!champion.here() && !champion.gathering() && scene.beat(40)) {
        scene.hint(LandmarksCopy.bossWaiting(), NamedTextColor.YELLOW);
      }
      return;
    }
    fire(at.get());
    acts.values().forEach(act -> act.tick(at.get()));
    if (scene.beat(6) && shielded()) {
      scene
          .world()
          .spawnParticle(
              Particle.ENCHANT, scene.location(at.get()).add(0, 1.4, 0), 24, 0.6, 1, 0.6);
    }
  }

  private void fire(Spot at) {
    if (fresh) {
      fresh = false;
      acts.forEach((move, act) -> {
        if (move instanceof Boss.Call) act.begin(at);
      });
    }
    var fired = clock.fire(scene.now());
    clock = fired.clock();
    for (var move : fired.due()) {
      if (acts.values().stream().noneMatch(Act::busy)) act(at, move);
    }
  }

  private void act(Spot at, Boss.Move move) {
    var act = acts.get(move);
    if (act != null) act.begin(at);
  }

  @Override
  public boolean closed() {
    return champion.here();
  }

  @Override
  public boolean done() {
    return champion.slain();
  }

  @Override
  public void stop() {
    acts.values().forEach(Act::stop);
    champion.stop();
  }

  @Override
  public Status status() {
    if (!champion.here()) {
      return new Status(Texts.STEPS.of(rules.id()), 1, BossBar.Color.PURPLE);
    }
    var name = Texts.MOBS.of(rules.foe().name());
    return shielded()
        ? new Status(LandmarksCopy.bossGuarded(name), champion.left(), BossBar.Color.BLUE)
        : new Status(name, champion.left(), BossBar.Color.RED);
  }
}
