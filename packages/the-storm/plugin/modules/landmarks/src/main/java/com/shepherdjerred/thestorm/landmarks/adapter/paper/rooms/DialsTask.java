package com.shepherdjerred.thestorm.landmarks.adapter.paper.rooms;

import com.shepherdjerred.thestorm.landmarks.adapter.paper.scene.Scene;
import com.shepherdjerred.thestorm.landmarks.domain.LandmarksCopy;
import com.shepherdjerred.thestorm.landmarks.domain.Spot;
import com.shepherdjerred.thestorm.landmarks.domain.puzzle.Marks;
import com.shepherdjerred.thestorm.landmarks.domain.puzzle.Rings;
import com.shepherdjerred.thestorm.landmarks.domain.step.Dials;
import java.util.HashSet;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.Color;
import org.bukkit.Particle;
import org.bukkit.Sound;
import org.bukkit.entity.Player;

/** Over each dial hangs what its ring and the sky show. Sneaking on a dial turns the ring. */
final class DialsTask implements Task {
  private static final Particle.DustOptions OFF =
      new Particle.DustOptions(Color.fromRGB(0xE08A4B), 1.3F);
  private static final Particle.DustOptions MATCHED =
      new Particle.DustOptions(Color.fromRGB(0x5FD38D), 1.3F);

  private static final int AGAIN = 60;

  private final Scene scene;
  private final List<Spot> dials;
  private final Rings rings;
  private final Labels labels;

  /** Who is sneaking, so that each time counts once. */
  private final Set<UUID> sneaking = new HashSet<>();

  DialsTask(Dials rules, Scene scene) {
    this.scene = scene;
    dials = Dials.DIALS.stream().map(scene.spots()::one).toList();
    var signs = LandmarksCopy.dialsSigns().size();
    rings = new Rings(new Rings.Size(dials.size(), signs, rules.spare()), scene.random());
    labels = new Labels(scene);
  }

  @Override
  public Result tick(List<Player> inside) {
    if (labels.empty()) show();
    if (scene.beat(AGAIN)) {
      scene.hint(LandmarksCopy.dialsHint(), NamedTextColor.YELLOW);
    }
    if (scene.beat(5)) draw();
    for (var player : inside) {
      if (!player.isSneaking()) {
        sneaking.remove(player.getUniqueId());
      } else if (sneaking.add(player.getUniqueId())) {
        var result = sneaks(Scene.at(player));
        if (result != Result.OPEN) return result;
      }
    }
    return Result.OPEN;
  }

  private void draw() {
    for (var k = 0; k < dials.size(); k++) {
      scene.circle(dials.get(k), Marks.SIZE, matches(k) ? MATCHED : OFF);
    }
  }

  private Result sneaks(Spot at) {
    for (var k = 0; k < dials.size(); k++) {
      if (Marks.on(dials.get(k), at)) return turn(k);
    }
    return Result.OPEN;
  }

  private Result turn(int dial) {
    var turned = rings.turn(dial);
    scene.sound(dials.get(dial), Sound.BLOCK_COPPER_TRAPDOOR_OPEN, 0.7F);
    labels.hide();
    return switch (turned) {
      case TURNED -> Result.OPEN;
      case MATCHED -> Result.SOLVED;
      case SLIPPED -> {
        scene.sound(dials.get(dial), Sound.BLOCK_ANVIL_LAND, 0.6F);
        yield Result.WAKE;
      }
    };
  }

  private boolean matches(int dial) {
    return rings.now().get(dial).equals(rings.sky().get(dial));
  }

  private void show() {
    var signs = LandmarksCopy.dialsSigns();
    for (var k = 0; k < dials.size(); k++) {
      var text =
          LandmarksCopy.dialsLabel(
              LandmarksCopy.dialsRings().get(k),
              signs.get(rings.now().get(k)),
              signs.get(rings.sky().get(k)));
      var color = matches(k) ? NamedTextColor.GREEN : NamedTextColor.GOLD;
      labels.show(dials.get(k).plus(0, 2.1, 0), text, color);
    }
  }

  @Override
  public Optional<String> bar() {
    return Optional.of(LandmarksCopy.dialsBar(rings.left()));
  }

  @Override
  public String alarm() {
    return LandmarksCopy.dialsSlipped();
  }

  @Override
  public void hide() {
    labels.hide();
  }

  @Override
  public double progress() {
    return (double) rings.matched() / dials.size();
  }
}
