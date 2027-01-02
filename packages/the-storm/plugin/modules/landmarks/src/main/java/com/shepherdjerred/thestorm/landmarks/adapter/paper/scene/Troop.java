package com.shepherdjerred.thestorm.landmarks.adapter.paper.scene;

import com.shepherdjerred.thestorm.landmarks.domain.LandmarksCopy;
import com.shepherdjerred.thestorm.landmarks.domain.Spot;
import com.shepherdjerred.thestorm.landmarks.domain.step.Bark;
import com.shepherdjerred.thestorm.landmarks.domain.step.Body;
import com.shepherdjerred.thestorm.landmarks.domain.step.MobSpec;
import com.shepherdjerred.thestorm.landmarks.domain.step.Trait;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.function.Function;
import java.util.function.Predicate;
import org.bukkit.Material;
import org.bukkit.Particle;
import org.bukkit.Sound;
import org.bukkit.Tag;
import org.bukkit.attribute.Attribute;
import org.bukkit.entity.EntityType;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Mob;
import org.bukkit.entity.Player;
import org.bukkit.event.entity.EntityDamageByEntityEvent;
import org.bukkit.event.entity.EntityDamageEvent;
import org.bukkit.inventory.EquipmentSlot;
import org.bukkit.inventory.ItemStack;

/** Mobs that fight together: each with its own idea, none of them ever lost. */
public final class Troop {
  private static final int SECOND = 20;

  /** A mob below this share of its health looks for a refuge. */
  private static final double HURT = 0.4;

  /** With this few left, they glow through the walls. */
  private static final int LAST = 2;

  /**
   * One of them.
   *
   * @param home where it came from
   */
  public record Member(String name, MobSpec spec, Mob mob, Spot home) {
    /** What is left of its health, 0 to 1. */
    public double left() {
      var most = mob.getAttribute(Attribute.MAX_HEALTH);
      return most == null ? 1 : mob.getHealth() / most.getValue();
    }
  }

  /**
   * Where they may go.
   *
   * @param holds the part of the site they fight in
   * @param refuge where a hurt one runs to
   */
  public record Range(Predicate<Spot> holds, Function<Spot, Optional<Spot>> refuge) {
    /** One without a refuge. */
    public static Range of(Predicate<Spot> holds) {
      return new Range(holds, _ -> Optional.empty());
    }
  }

  private final Map<String, MobSpec> mobs;
  private final Range range;
  private final Scene scene;
  private final Roots roots;
  private final List<Member> living = new ArrayList<>();

  public Troop(Map<String, MobSpec> mobs, Range range, Scene scene) {
    this.mobs = mobs;
    this.range = range;
    this.scene = scene;
    roots = new Roots(scene);
  }

  public List<Member> living() {
    return List.copyOf(living);
  }

  public int size() {
    return living.size();
  }

  /** What a mob is. */
  public MobSpec spec(String mob) {
    var spec = mobs.get(mob);
    if (spec == null) throw new IllegalStateException("No mob is called " + mob);
    return spec;
  }

  // ---- bringing them -------------------------------------------------------------------------

  /** Brings {@code alone} of them, or more for more players, to these spots in turn. */
  public void bring(String name, int alone, List<Spot> from) {
    var crowd = scene.tools().config().difficulty().crowd();
    // There is only ever one mother.
    var count = mother(spec(name)) ? alone : crowd.count(alone, scene.crowd());
    for (var k = 0; k < count; k++) bring(name, from.get(k % from.size()));
  }

  private static boolean mother(MobSpec spec) {
    return spec.trait() instanceof Trait.Brooding;
  }

  /** Brings one of them. */
  public void bring(String name, Spot home) {
    var spec = spec(name);
    var crowd = scene.tools().config().difficulty().crowd();
    var factor = mother(spec) ? crowd.boss(scene.crowd()) : crowd.health(scene.crowd());
    var own = spec.body();
    var body = new Body(own.health() * factor, own.damage(), own.speed(), own.scale());
    var random = scene.random();
    var at = home.plus(random.nextDouble() - 0.5, 0.1, random.nextDouble() - 0.5);
    var order =
        new EventMobs.Order(
            EntityType.valueOf(spec.entity()), body, Texts.MOBS.of(name), scene.level());
    var mob = scene.spawn(order, at, fresh -> wear(fresh, spec.wears()));
    living.add(new Member(name, spec, mob, home));
    var special = trait(name, spec.trait());
    scene.tools().mobs().behave(mob, special);
    if (special instanceof Barked barked) barked.show(mob);
    scene.chase(mob);
  }

  private static void wear(Mob mob, String head) {
    var block = Material.valueOf(head);
    if (block.isAir() || !mob.canUseEquipmentSlot(EquipmentSlot.HEAD)) return;
    mob.getEquipment().setHelmet(new ItemStack(block));
  }

  // ---- what is special about them ------------------------------------------------------------

  private EventMob trait(String name, Trait trait) {
    return switch (trait) {
      case Trait.Plain _, Trait.Mending _, Trait.Brooding _ -> EventMob.PLAIN;
      case Trait.Rooting(var time) ->
          new EventMob() {
            @Override
            public void hits(Player player, EntityDamageByEntityEvent event) {
              if (event.getFinalDamage() > 0) roots.hold(player, time);
            }
          };
      case Trait.Barked(var plates) -> new Barked(name, new Bark(plates));
    };
  }

  /** Shows its plates in its name. Each hit breaks one. */
  private final class Barked implements EventMob {
    private final String name;
    private Bark bark;

    Barked(String name, Bark bark) {
      this.name = name;
      this.bark = bark;
    }

    @Override
    public void hurt(EntityDamageEvent event, Player by) {
      if (bark.gone() || !(event.getEntity() instanceof LivingEntity mob)) return;
      event.setDamage(0);
      // A sweep or a bow held for a moment is one hit, like everything else.
      bark = bark.hit(Tag.ITEMS_AXES.isTagged(by.getInventory().getItemInMainHand().getType()));
      var at = Scene.at(mob);
      scene.sound(at, bark.gone() ? Sound.ITEM_SHIELD_BREAK : Sound.BLOCK_WOOD_BREAK, 0.8F);
      scene
          .world()
          .spawnParticle(
              Particle.BLOCK,
              mob.getEyeLocation(),
              14,
              0.3,
              0.4,
              0.3,
              0,
              Material.PALE_OAK_WOOD.createBlockData());
      if (bark.gone() && mob.getEquipment() != null) mob.getEquipment().setHelmet(null);
      show(mob);
    }

    void show(LivingEntity mob) {
      var plain = Texts.MOBS.of(name);
      var text =
          bark.gone() ? plain : LandmarksCopy.mobPlates(plain, "\u25AE".repeat(bark.plates()));
      scene.tools().mobs().name(mob, text, scene.level());
    }
  }

  // ---- while they live -----------------------------------------------------------------------

  /** Call this every tick. */
  public void tick() {
    count();
    roots.tick();
    if (!scene.beat(SECOND)) return;
    for (var one : living()) {
      var at = Scene.at(one.mob());
      if (!range.holds().test(at)) {
        one.mob().teleport(scene.location(one.home()));
        one.mob().setFallDistance(0);
      }
      retreatOrChase(one, at);
      if (one.spec().trait() instanceof Trait.Mending(var share, var radius)) {
        mend(one, share, radius);
      }
      if (living.size() <= LAST) one.mob().setGlowing(true);
    }
  }

  /** Strikes off the dead. One that vanished without dying comes back within a second. */
  private void count() {
    var lost = new ArrayList<Member>();
    living.removeIf(one -> {
      var slain = scene.tools().mobs().slain(one.mob());
      if (!slain && (one.mob().isValid() || !scene.beat(SECOND))) return false;
      scene.tools().mobs().forget(one.mob());
      if (!slain) lost.add(one);
      return true;
    });
    lost.forEach(one -> bring(one.name(), one.home()));
  }

  private void retreatOrChase(Member one, Spot at) {
    var refuge =
        one.left() < HURT && !mother(one.spec())
            ? range.refuge().apply(at)
            : Optional.<Spot>empty();
    if (refuge.isPresent()) {
      one.mob().getPathfinder().moveTo(scene.location(refuge.get()), 1.15);
    } else {
      scene.chase(one.mob());
    }
  }

  /** A line of sap runs from the tender to each mob it heals. */
  private void mend(Member tender, double share, double radius) {
    var from = Scene.at(tender.mob());
    for (var other : living) {
      var to = Scene.at(other.mob());
      if (other.equals(tender) || to.distance(from) > radius || other.left() >= 1) continue;
      heal(other.mob(), share);
      for (var k = 0.0; k <= 1; k += 0.1) {
        scene
            .world()
            .spawnParticle(
                Particle.HAPPY_VILLAGER,
                from.x() + (to.x() - from.x()) * k,
                from.y() + 1.2,
                from.z() + (to.z() - from.z()) * k,
                1,
                0,
                0,
                0);
      }
    }
  }

  /** Gives a mob back a share of its health. */
  public static void heal(Mob mob, double share) {
    var most = mob.getAttribute(Attribute.MAX_HEALTH);
    if (most == null || mob.isDead() || mob.getHealth() >= most.getValue()) return;
    mob.setHealth(Math.min(most.getValue(), mob.getHealth() + share * most.getValue()));
    mob.getWorld().spawnParticle(Particle.HEART, mob.getEyeLocation(), 1, 0.2, 0.2, 0.2);
  }

  /** Takes them all out of the world. */
  public void stop() {
    living.forEach(one -> scene.tools().mobs().remove(one.mob()));
    living.clear();
    roots.stop();
  }
}
