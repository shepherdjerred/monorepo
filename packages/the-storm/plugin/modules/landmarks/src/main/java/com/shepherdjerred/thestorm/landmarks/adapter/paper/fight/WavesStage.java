package com.shepherdjerred.thestorm.landmarks.adapter.paper.fight;

import com.shepherdjerred.thestorm.landmarks.adapter.paper.scene.Scene;
import com.shepherdjerred.thestorm.landmarks.adapter.paper.scene.Stage;
import com.shepherdjerred.thestorm.landmarks.adapter.paper.scene.Texts;
import com.shepherdjerred.thestorm.landmarks.adapter.paper.scene.Troop;
import com.shepherdjerred.thestorm.landmarks.domain.LandmarksCopy;
import com.shepherdjerred.thestorm.landmarks.domain.Spot;
import com.shepherdjerred.thestorm.landmarks.domain.step.Trait;
import com.shepherdjerred.thestorm.landmarks.domain.step.WaveClock;
import com.shepherdjerred.thestorm.landmarks.domain.step.Waves;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import net.kyori.adventure.bossbar.BossBar;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.Sound;

/** Waves of mobs out of the burrows, each with one new idea. */
public final class WavesStage implements Stage {
  private static final int SECOND = 20;

  /** A brood mother waits while this many mobs are left. */
  private static final int FULL = 14;

  private final Waves waves;
  private final Scene scene;
  private final WaveClock clock;
  private final Pools pools;
  private final Troop troop;
  private Instant brood = Instant.MAX;
  private int sent = 1;
  private boolean done;

  public WavesStage(Waves waves, Scene scene) {
    this.waves = waves;
    this.scene = scene;
    var middle = scene.spots().one(waves.ground().centre());
    clock = new WaveClock(waves.horde().waves().size(), waves.horde().pause(), scene.now());
    pools = new Pools(waves.pools(), scene);
    var range = new Troop.Range(at -> waves.ground().holds(middle, at), pools::near);
    troop = new Troop(waves.horde().mobs(), range, scene);
    scene.title(Texts.STEPS.of(waves.id()), Texts.STEP_HINTS.of(waves.id()));
  }

  @Override
  public void tick() {
    var now = scene.now();
    troop.tick();
    pools.tick(troop.living().stream().map(Troop.Member::mob).toList());
    if (scene.beat(SECOND)) everySecond(now);
    switch (clock.look(troop.size(), now)) {
      case SEND -> send(waves.horde().waves().get(clock.wave()), now);
      case DONE -> done = true;
      case WAIT -> {
        // The wave is still fighting, or the next one is on its way.
      }
    }
  }

  private void send(Waves.Wave wave, Instant now) {
    for (var group : wave.groups()) {
      var from = group.from().stream().flatMap(name -> scene.spots().all(name).stream()).toList();
      troop.bring(group.mob(), group.count(), from);
      if (troop.spec(group.mob()).trait() instanceof Trait.Brooding(var every, var _, var _)) {
        brood = now.plus(every);
      }
    }
    sent = Math.max(1, troop.size());
    pools.open(wave.pools());
    scene.title(Texts.WAVES.of(wave.name()), Texts.WAVE_HINTS.of(wave.name()));
    scene
        .fighters()
        .forEach(player -> scene.sound(Scene.at(player), Sound.ENTITY_CREAKING_ACTIVATE, 0.7F));
  }

  private void everySecond(Instant now) {
    mother()
        .ifPresent(mother -> {
          if (mother.spec().trait() instanceof Trait.Brooding brooding) breed(brooding, now);
        });
    if (pools.any() && scene.beat(5 * SECOND)) {
      scene.hint(LandmarksCopy.wavePool(), NamedTextColor.GOLD);
    } else if (troop.size() == 0 && clock.wave() + 1 < waves.horde().waves().size()) {
      scene.hint(
          LandmarksCopy.waveNext(clock.wave() + 2, waves.horde().waves().size()),
          NamedTextColor.YELLOW);
    }
  }

  private Optional<Troop.Member> mother() {
    return troop.living().stream()
        .filter(one -> one.spec().trait() instanceof Trait.Brooding)
        .findFirst();
  }

  /** Where everything but the mother comes from. */
  private List<Spot> burrows() {
    return waves.horde().waves().stream()
        .flatMap(wave -> wave.groups().stream())
        .filter(group -> !(troop.spec(group.mob()).trait() instanceof Trait.Brooding))
        .flatMap(group -> group.from().stream())
        .distinct()
        .flatMap(name -> scene.spots().all(name).stream())
        .toList();
  }

  private void breed(Trait.Brooding brooding, Instant now) {
    if (now.isBefore(brood)) return;
    brood = now.plus(brooding.every());
    if (troop.size() >= FULL) return;
    var burrows = burrows();
    for (var k = 0; k < brooding.young(); k++) {
      troop.bring(brooding.mob(), burrows.get(scene.random().nextInt(burrows.size())));
    }
    sent = Math.max(sent, troop.size());
  }

  @Override
  public boolean done() {
    return done;
  }

  @Override
  public void stop() {
    troop.stop();
    pools.stop();
  }

  @Override
  public Status status() {
    var mother = mother();
    if (mother.isPresent()) {
      return new Status(Texts.MOBS.of(mother.get().name()), mother.get().left(), BossBar.Color.RED);
    }
    var all = waves.horde().waves().size();
    if (troop.size() == 0) {
      return new Status(
          Texts.STEPS.of(waves.id()), (clock.wave() + 1.0) / all, BossBar.Color.GREEN);
    }
    return new Status(
        LandmarksCopy.waveBar(clock.wave() + 1, all, troop.size()),
        (double) troop.size() / sent,
        BossBar.Color.GREEN);
  }
}
