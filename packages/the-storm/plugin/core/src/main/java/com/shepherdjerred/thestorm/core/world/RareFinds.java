package com.shepherdjerred.thestorm.core.world;

import java.util.Optional;
import java.util.Set;
import java.util.concurrent.atomic.AtomicReference;
import java.util.random.RandomGenerator;
import org.bukkit.World;
import org.bukkit.entity.Entity;
import org.bukkit.entity.EntityType;

/**
 * How likely the rarest finds, Storm Shards and spell books, are in each world. They are as likely
 * everywhere as their own settings say, until one world is made the place to look for them.
 *
 * <p>Published by the plugin as a core service. Safe from any thread.
 */
public final class RareFinds {

  /**
   * One world where rare finds stay as likely as their settings say, while they are rarer in every
   * other.
   *
   * @param world the name of that world
   * @param elsewhere the share of the usual chance left everywhere else, above 0 and at most 1
   * @param kept entity types that keep their usual chance wherever they die
   */
  public record Home(String world, double elsewhere, Set<EntityType> kept) {
    public Home {
      if (!(elsewhere > 0 && elsewhere <= 1)) {
        throw new IllegalArgumentException(
            "elsewhere must be above 0 and at most 1 but was " + elsewhere);
      }
      kept = Set.copyOf(kept);
    }
  }

  private final AtomicReference<Optional<Home>> home = new AtomicReference<>(Optional.empty());

  /** Makes rare finds rarer outside {@code found}, or equally likely everywhere when empty. */
  public void home(Optional<Home> found) {
    home.set(found);
  }

  /**
   * Whether a rare find that {@code world} was about to give is given. Ask once per find; the
   * answer is random where finds are rarer.
   */
  public boolean given(World world, RandomGenerator random) {
    var share =
        home.get()
            .filter(one -> !one.world().equals(world.getName()))
            .map(Home::elsewhere)
            .orElse(1.0);
    return share == 1 || random.nextDouble() < share;
  }

  /** Whether a rare find that {@code fallen} was about to leave behind is left. */
  public boolean left(Entity fallen, RandomGenerator random) {
    return home.get().filter(one -> one.kept().contains(fallen.getType())).isPresent()
        || given(fallen.getWorld(), random);
  }
}
