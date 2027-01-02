package com.shepherdjerred.thestorm.mobs.adapter.paper;

import com.shepherdjerred.thestorm.mobs.app.PlaceLevels;
import com.shepherdjerred.thestorm.mobs.domain.level.LevelCalculator;
import com.shepherdjerred.thestorm.mobs.domain.level.Levelled;
import java.util.random.RandomGenerator;
import net.kyori.adventure.text.Component;
import org.bukkit.Location;
import org.bukkit.entity.LivingEntity;

/** The level rules of natural spawns, for mobs that do not spawn naturally. */
record PaperPlaceLevels(LevelCalculator calculator, LevelApplier applier, RandomGenerator random)
    implements PlaceLevels {

  @Override
  public int levelAt(Location at) {
    return calculator.level(SpawnListener.site(at), random).map(Levelled::level).orElse(0);
  }

  @Override
  public void apply(LivingEntity mob, int level) {
    if (level > 0) applier.apply(mob, level);
  }

  @Override
  public Component plate(int level) {
    return applier.plate(level);
  }
}
