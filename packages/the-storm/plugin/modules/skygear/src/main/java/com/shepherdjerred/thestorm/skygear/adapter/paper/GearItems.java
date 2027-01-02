package com.shepherdjerred.thestorm.skygear.adapter.paper;

import com.shepherdjerred.thestorm.skygear.app.SkyMaterials;
import com.shepherdjerred.thestorm.skygear.domain.GearConfig;
import com.shepherdjerred.thestorm.skygear.domain.GearKind;
import io.papermc.paper.datacomponent.DataComponentTypes;
import io.papermc.paper.datacomponent.item.ItemLore;
import io.papermc.paper.datacomponent.item.UseCooldown;
import java.util.Objects;
import java.util.Optional;
import java.util.OptionalInt;
import java.util.UUID;
import java.util.function.Predicate;
import java.util.random.RandomGenerator;
import net.kyori.adventure.key.Key;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import net.kyori.adventure.text.format.TextDecoration;
import org.bukkit.Material;
import org.bukkit.NamespacedKey;
import org.bukkit.inventory.Inventory;
import org.bukkit.inventory.ItemStack;
import org.bukkit.persistence.PersistentDataType;
import org.jspecify.annotations.Nullable;

/**
 * Makes and recognises the custom items. What an item is comes only from its persistent data; its
 * name, lore and model are for show.
 */
final class GearItems implements SkyMaterials {

  /**
   * Under every custom item: it cannot be placed, eaten, fed, burned or brewed, and no mob wants
   * it. Crafting and renaming are its only uses, and {@link ItemGuard} stops those.
   */
  static final Material BASE = Material.POPPED_CHORUS_FRUIT;

  /** The cooldown every hook shares, so a second hook is no way around the first one's. */
  static final Key HOOK_COOLDOWN = Key.key("thestorm", "grappling_hook");

  static final Key CHARM_COOLDOWN = Key.key("thestorm", "wind_charm");

  private static final NamespacedKey KIND = new NamespacedKey("thestorm", "skygear");
  private static final NamespacedKey SERIAL = new NamespacedKey("thestorm", "skygear_serial");

  /**
   * A custom item.
   *
   * @param serial the one-of-a-kind number on an item that can be built into the world
   */
  record Gear(GearKind kind, Optional<UUID> serial) {}

  private final GearConfig config;
  private final GearText text;
  private final RandomGenerator random;

  GearItems(GearConfig config, RandomGenerator random) {
    this.config = config;
    this.text = new GearText(config);
    this.random = random;
  }

  @Override
  public ItemStack create(Part part, int amount) {
    return create(
        switch (part) {
          case SKYGLASS -> GearKind.SKYGLASS;
          case ROOT_CLAW -> GearKind.ROOT_CLAW;
          case STORM_CORE -> GearKind.STORM_CORE;
          case SKYSHIP_ROPE -> GearKind.SKYSHIP_ROPE;
          case BOTTLED_GUST -> GearKind.BOTTLED_GUST;
        },
        amount);
  }

  /** A new stack; an item that can be built gets a serial number of its own. */
  ItemStack create(GearKind kind, int amount) {
    if (amount < 1 || amount > stack(kind)) {
      throw new IllegalArgumentException(
          "a stack of " + kind + " holds 1.." + stack(kind) + ", not " + amount);
    }
    return kind.isDeployed()
        ? create(new Gear(kind, Optional.of(new UUID(random.nextLong(), random.nextLong()))))
        : create(new Gear(kind, Optional.empty())).asQuantity(amount);
  }

  /** The one item that is {@code gear}. */
  ItemStack create(Gear gear) {
    var kind = gear.kind();
    var look = Objects.requireNonNull(config.goods().looks().get(kind));
    var item = ItemStack.of(BASE);
    item.setData(
        DataComponentTypes.ITEM_NAME, Component.text(text.name(kind), NamedTextColor.AQUA));
    item.setData(
        DataComponentTypes.LORE,
        ItemLore.lore(text.lore(kind).stream().map(GearItems::loreLine).toList()));
    item.setData(DataComponentTypes.ITEM_MODEL, Key.key(look.model()));
    item.setData(DataComponentTypes.MAX_STACK_SIZE, look.stack());
    item.setData(DataComponentTypes.ENCHANTMENT_GLINT_OVERRIDE, look.glint());
    cooldown(kind)
        .ifPresent(group ->
            item.setData(
                DataComponentTypes.USE_COOLDOWN,
                UseCooldown.useCooldown(1).cooldownGroup(group).build()));
    item.editPersistentDataContainer(data -> {
      data.set(KIND, PersistentDataType.STRING, kind.id());
      gear.serial()
          .ifPresent(serial -> data.set(SERIAL, PersistentDataType.STRING, serial.toString()));
    });
    return item;
  }

  private static Optional<Key> cooldown(GearKind kind) {
    if (kind.isHook()) {
      return Optional.of(HOOK_COOLDOWN);
    }
    return kind == GearKind.WIND_CHARM || kind == GearKind.SPENT_WIND_CHARM
        ? Optional.of(CHARM_COOLDOWN)
        : Optional.empty();
  }

  /** What {@code item} is, or empty when it is no custom item. */
  Optional<Gear> read(@Nullable ItemStack item) {
    if (item == null || item.getType() != BASE) {
      return Optional.empty();
    }
    var data = item.getPersistentDataContainer();
    var id = data.get(KIND, PersistentDataType.STRING);
    if (id == null) {
      return Optional.empty();
    }
    var kind =
        GearKind.byId(id)
            .orElseThrow(() -> new IllegalStateException("unknown Skylands item: " + id));
    var serial = Optional.ofNullable(data.get(SERIAL, PersistentDataType.STRING));
    if (serial.isPresent() != kind.isDeployed()) {
      throw new IllegalStateException("a " + id + " has a wrong serial number: " + serial);
    }
    return Optional.of(new Gear(kind, serial.map(UUID::fromString)));
  }

  boolean is(@Nullable ItemStack item, GearKind kind) {
    return read(item).filter(gear -> gear.kind() == kind).isPresent();
  }

  /** The first slot holding {@code kind}. */
  OptionalInt find(Inventory inventory, GearKind kind) {
    return slot(inventory, gear -> gear.kind() == kind);
  }

  /** The slot holding the one item with {@code serial}. */
  OptionalInt find(Inventory inventory, UUID serial) {
    return slot(inventory, gear -> gear.serial().filter(serial::equals).isPresent());
  }

  private OptionalInt slot(Inventory inventory, Predicate<Gear> wanted) {
    for (var slot = 0; slot < inventory.getSize(); slot++) {
      if (read(inventory.getItem(slot)).filter(wanted).isPresent()) {
        return OptionalInt.of(slot);
      }
    }
    return OptionalInt.empty();
  }

  /** Takes one item out of {@code slot}. */
  static void takeOne(Inventory inventory, int slot) {
    var item = Objects.requireNonNull(inventory.getItem(slot), "nothing to take");
    inventory.setItem(slot, item.getAmount() == 1 ? null : item.asQuantity(item.getAmount() - 1));
  }

  int stack(GearKind kind) {
    return Objects.requireNonNull(config.goods().looks().get(kind)).stack();
  }

  String plainName(GearKind kind) {
    return text.name(kind);
  }

  private static Component loreLine(String line) {
    return Component.text(line, NamedTextColor.GRAY)
        .decoration(TextDecoration.ITALIC, TextDecoration.State.FALSE);
  }
}
