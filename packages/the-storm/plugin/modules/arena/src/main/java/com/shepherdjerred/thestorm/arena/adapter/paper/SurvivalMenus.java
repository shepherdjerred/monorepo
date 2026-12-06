package com.shepherdjerred.thestorm.arena.adapter.paper;

import com.shepherdjerred.thestorm.arena.domain.ArenaCopy;
import com.shepherdjerred.thestorm.arena.domain.geometry.BlockPos;
import com.shepherdjerred.thestorm.arena.domain.survival.SurvivalContent;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import net.kyori.adventure.text.Component;
import org.bukkit.Material;
import org.bukkit.entity.Player;
import org.bukkit.inventory.Inventory;
import org.bukkit.inventory.InventoryHolder;
import org.bukkit.inventory.ItemStack;
import org.jspecify.annotations.Nullable;

/** Server-owned station menus; icon stacks are never transferable into a player's inventory. */
final class SurvivalMenus {
  record Swap(
      BlockPos station,
      List<ItemStack> bundle,
      java.util.function.BooleanSupplier claimable,
      Runnable claimed,
      int lockerSlot) {}

  private record Choice(String label, Material icon, Runnable buy, String description) {
    Choice(String label, Material icon, Runnable buy) {
      this(label, icon, buy, "");
    }
  }

  private enum Tab {
    WEAPONS,
    ARMOR,
    SUPPLIES
  }

  private enum Page {
    CRAFT,
    BANK,
    LOCKER,
    NODE,
    BOON,
    AUGMENT,
    SWAP
  }

  private static final class Menu implements InventoryHolder {
    private final UUID owner;
    private final BlockPos station;
    private final List<Choice> choices;
    private final Page page;
    private @Nullable Inventory inventory;

    Menu(UUID owner, BlockPos station, List<Choice> choices, Page page) {
      this.owner = owner;
      this.station = station;
      this.choices = List.copyOf(choices);
      this.page = page;
    }

    @Override
    public Inventory getInventory() {
      if (inventory == null) {
        throw new IllegalStateException("Menu is not built");
      }
      return inventory;
    }
  }

  private final SurvivalRunner runner;

  SurvivalMenus(SurvivalRunner runner) {
    this.runner = runner;
  }

  boolean owns(UUID id, Inventory inventory) {
    return inventory.getHolder() instanceof Menu menu
        && menu.owner.equals(id)
        && runner.isFighter(id)
        && switch (menu.page) {
          case NODE -> runner.map().resource(menu.station).isPresent();
          case BOON, AUGMENT -> runner.map().machine(menu.station).isPresent();
          case CRAFT, BANK, LOCKER -> runner.map().station(menu.station).isPresent();
          case SWAP ->
              runner.map().station(menu.station).isPresent()
                  || runner.map().content().boxSites().stream()
                      .anyMatch(site -> site.block().equals(menu.station));
        };
  }

  void open(Player player, SurvivalContent.Station station) {
    if (!runner.isFighter(player.getUniqueId())) {
      return;
    }
    if (station.type() == SurvivalContent.StationType.BANK) {
      bank(player, station, Page.BANK);
      return;
    }
    open(
        player,
        station,
        station.type() == SurvivalContent.StationType.INFIRMARY ? Tab.SUPPLIES : Tab.WEAPONS);
  }

  private void open(Player player, SurvivalContent.Station station, Tab tab) {
    var choices = new ArrayList<Choice>();
    choices.add(
        new Choice(
            ArenaCopy.survivalMenuTabWeapons(),
            Material.IRON_SWORD,
            () -> open(player, station, Tab.WEAPONS)));
    choices.add(
        new Choice(
            ArenaCopy.survivalMenuTabArmor(),
            Material.IRON_CHESTPLATE,
            () -> open(player, station, Tab.ARMOR)));
    choices.add(
        new Choice(
            ArenaCopy.survivalMenuTabSupplies(),
            Material.BREAD,
            () -> open(player, station, Tab.SUPPLIES)));
    runner.map().content().recipes().stream()
        .filter(r -> r.station() == station.type())
        .filter(r -> tab(SurvivalItems.material(r.material())) == tab)
        .forEach(recipe ->
            choices.add(
                new Choice(
                    ArenaCopy.survivalMenuRecipeChoice(
                        recipe.name(),
                        recipe.ingredients().entrySet().stream()
                            .map(e ->
                                e.getValue()
                                    + " "
                                    + SurvivalItems.name(SurvivalItems.material(e.getKey())))
                            .collect(java.util.stream.Collectors.joining(", "))),
                    SurvivalItems.material(recipe.material()),
                    () -> runner.actions().craft(player, recipe))));
    if (tab == Tab.WEAPONS) {
      choices.add(
          new Choice(
              ArenaCopy.survivalMenuRepairWeapon(),
              Material.ANVIL,
              () -> new SurvivalEquipment(runner).repair(player, false)));
      choices.add(
          new Choice(
              ArenaCopy.survivalMenuEnchantEquipment(),
              Material.ENCHANTED_BOOK,
              () -> new SurvivalEquipment(runner).enchant(player)));
    } else if (tab == Tab.ARMOR) {
      choices.add(
          new Choice(
              ArenaCopy.survivalMenuRepairArmor(),
              Material.ANVIL,
              () -> new SurvivalEquipment(runner).repair(player, true)));
      choices.add(
          new Choice(
              ArenaCopy.survivalMenuEnchantEquipment(),
              Material.ENCHANTED_BOOK,
              () -> new SurvivalEquipment(runner).enchant(player)));
    }
    if (station.type() == SurvivalContent.StationType.INFIRMARY && tab == Tab.SUPPLIES)
      choices.add(
          new Choice(
              ArenaCopy.survivalMenuEchoTotemChoice(),
              Material.TOTEM_OF_UNDYING,
              () -> runner.actions().echoTotem(player)));
    if (choices.size() > 30) {
      throw new IllegalStateException("Station has too many choices");
    }
    var menu = new Menu(player.getUniqueId(), station.block(), choices, Page.CRAFT);
    var inventory =
        runner
            .context()
            .server()
            .createInventory(
                menu,
                54,
                Component.text(
                    ArenaCopy.survivalMenuStationTitle(
                        SurvivalPresentation.stationName(station.type()), tab.name())));
    menu.inventory = inventory;
    for (var i = 0; i < choices.size(); i++) {
      var choice = choices.get(i);
      var icon = ItemStack.of(choice.icon());
      describe(icon, choice);
      inventory.setItem(choiceSlot(menu, i), icon);
    }
    var separator = ItemStack.of(Material.GRAY_STAINED_GLASS_PANE);
    separator.editMeta(
        meta -> meta.displayName(Component.text(ArenaCopy.survivalMenuSeparatorName())));
    for (var slot = 9; slot < 18; slot++) inventory.setItem(slot, separator);
    var selected =
        inventory.getItem(
            switch (tab) {
              case WEAPONS -> 0;
              case ARMOR -> 1;
              case SUPPLIES -> 2;
            });
    if (selected != null) selected.editMeta(meta -> meta.setEnchantmentGlintOverride(true));
    player.openInventory(inventory);
  }

  private static void describe(ItemStack icon, Choice choice) {
    icon.editMeta(meta -> {
      meta.displayName(Component.text(choice.label()));
      if (!choice.description().isEmpty()) meta.lore(List.of(Component.text(choice.description())));
    });
  }

  private static Tab tab(Material material) {
    if (SurvivalItems.armorSlot(material).isPresent()) return Tab.ARMOR;
    var name = material.name();
    if (name.endsWith("_SWORD")
        || name.endsWith("_AXE")
        || name.endsWith("_SPEAR")
        || java.util.Set.of(
                Material.BOW, Material.CROSSBOW, Material.TRIDENT, Material.MACE, Material.SHIELD)
            .contains(material)) return Tab.WEAPONS;
    return Tab.SUPPLIES;
  }

  private void bank(Player player, SurvivalContent.Station station, Page page) {
    var choices = new ArrayList<Choice>();
    var items = runner.items();
    if (page == Page.BANK) {
      choices.add(
          new Choice(
              ArenaCopy.survivalMenuBankDeposit(),
              Material.CHEST,
              () -> {
                Texts.info(player, ArenaCopy.survivalMenuBankDeposited(items.deposit(player)));
                runner.feedback().play(player, SurvivalFeedback.Cue.PURCHASE);
              }));
      choices.add(
          new Choice(
              ArenaCopy.survivalMenuBankLockerChoice(),
              Material.ENDER_CHEST,
              () -> bank(player, station, Page.LOCKER)));
      var resources =
          runner.map().content().zones().stream()
              .flatMap(z -> z.resources().stream())
              .map(SurvivalContent.Resource::material)
              .collect(java.util.stream.Collectors.toCollection(java.util.TreeSet::new));
      resources.add("EMERALD");
      resources.add("ARROW");
      for (var resource : resources) {
        var material = SurvivalItems.material(resource);
        var balance = items.bank().supplies().count(resource);
        choices.add(
            new Choice(
                ArenaCopy.survivalMenuBankSupplyChoice(SurvivalItems.name(material), balance),
                material,
                () -> {
                  var amount =
                      Math.min(material.getMaxStackSize(), items.bank().supplies().count(resource));
                  if (amount == 0 || !items.withdraw(player, material, amount))
                    Texts.error(player, ArenaCopy.survivalMenuBankWithdrawFailed());
                  else runner.feedback().play(player, SurvivalFeedback.Cue.PURCHASE);
                }));
      }
    }
    var menu = new Menu(player.getUniqueId(), station.block(), choices, page);
    var inventory =
        runner
            .context()
            .server()
            .createInventory(
                menu,
                page == Page.LOCKER ? 54 : 27,
                Component.text(
                    page == Page.LOCKER
                        ? ArenaCopy.survivalMenuLockerTitle()
                        : ArenaCopy.survivalMenuBankTitle()));
    menu.inventory = inventory;
    fillBank(player, inventory, page, choices);
    player.openInventory(inventory);
  }

  private void fillBank(Player player, Inventory inventory, Page page, List<Choice> choices) {
    if (page == Page.LOCKER) {
      inventory.setContents(runner.items().bank().contents(player.getUniqueId()));
      return;
    }
    for (var i = 0; i < choices.size(); i++) {
      var choice = choices.get(i);
      var icon = ItemStack.of(choice.icon());
      icon.editMeta(meta -> {
        meta.displayName(Component.text(choice.label()));
        if (!choice.description().isEmpty())
          meta.lore(List.of(Component.text(choice.description())));
      });
      inventory.setItem(i, icon);
    }
  }

  void store(Player player, Inventory inventory, int slot) {
    if (!valid(player, inventory)) return;
    var menu = (Menu) java.util.Objects.requireNonNull(inventory.getHolder());
    if (menu.page != Page.BANK && menu.page != Page.LOCKER) return;
    if (!runner.items().store(player, slot))
      Texts.error(player, ArenaCopy.survivalMenuStoreFailed());
    else runner.feedback().play(player, SurvivalFeedback.Cue.PURCHASE);
    bank(player, runner.map().station(menu.station).orElseThrow(), menu.page);
  }

  boolean isMenu(Inventory inventory) {
    return inventory.getHolder() instanceof Menu;
  }

  void resource(Player player, SurvivalContent.Resource node) {
    var state = runner.map().state();
    var price = state.resourceTier(node) * 8;
    var choices =
        List.of(
            new Choice(
                ArenaCopy.survivalMenuNodeHarvest(state.harvestAmount(node)),
                SurvivalItems.material(node.material()),
                () -> runner.actions().gather(player, node)),
            new Choice(
                state.resourceTier(node) == 3
                    ? ArenaCopy.survivalMenuNodeFullyUpgraded()
                    : ArenaCopy.survivalMenuNodeImproveYield(price),
                Material.EXPERIENCE_BOTTLE,
                () -> runner.actions().upgradeNode(player, node)));
    var menu = new Menu(player.getUniqueId(), node.block(), choices, Page.NODE);
    var inventory =
        runner
            .context()
            .server()
            .createInventory(
                menu,
                9,
                Component.text(SurvivalItems.name(SurvivalItems.material(node.material()))));
    menu.inventory = inventory;
    fillBank(player, inventory, Page.NODE, choices);
    player.openInventory(inventory);
  }

  void click(Player player, Inventory inventory, int slot) {
    if (!valid(player, inventory)) return;
    var menu = (Menu) java.util.Objects.requireNonNull(inventory.getHolder());
    if (menu.page == Page.LOCKER) {
      withdrawLocker(player, menu, slot);
    } else {
      for (var index = 0; index < menu.choices.size(); index++) {
        if (choiceSlot(menu, index) == slot) {
          menu.choices.get(index).buy().run();
          break;
        }
      }
    }
    if ((menu.page == Page.BANK || menu.page == Page.LOCKER)
        && player.getOpenInventory().getTopInventory().equals(inventory))
      bank(player, runner.map().station(menu.station).orElseThrow(), menu.page);
    if (menu.page == Page.NODE) resource(player, runner.map().resource(menu.station).orElseThrow());
  }

  private void withdrawLocker(Player player, Menu menu, int slot) {
    var item =
        slot >= 0 && slot < 54 ? runner.items().bank().contents(player.getUniqueId())[slot] : null;
    if (item != null && !runner.items().weaponsFit(player, List.of(item))) {
      weaponSwap(
          player,
          new Swap(
              menu.station,
              List.of(item),
              () -> true,
              () -> bank(player, runner.map().station(menu.station).orElseThrow(), Page.LOCKER),
              slot));
      return;
    }
    if (!runner.items().withdraw(player, slot))
      Texts.error(player, ArenaCopy.survivalItemMakeRoomInventory());
  }

  void weaponSwap(Player player, Swap swap) {
    var choices = new ArrayList<Choice>();
    for (var slot = 0; slot < player.getInventory().getSize(); slot++) {
      var item = player.getInventory().getItem(slot);
      if (item == null || !runner.items().weapon(item)) continue;
      var identity = runner.items().identity(item);
      var selected = slot;
      choices.add(
          new Choice(
              ArenaCopy.survivalMenuSwapChoice(SurvivalItems.name(item.getType())),
              item.getType(),
              () -> {
                if (!swap.claimable().getAsBoolean()) {
                  player.closeInventory();
                  return;
                }
                if (runner
                    .items()
                    .swap(
                        player,
                        new SurvivalItems.Exchange(
                            selected, identity, swap.bundle(), swap.lockerSlot()))) {
                  player.closeInventory();
                  swap.claimed().run();
                } else Texts.error(player, ArenaCopy.survivalMenuSwapFailed());
              },
              ArenaCopy.survivalMenuSwapLore()));
    }
    simple(
        player,
        new Menu(player.getUniqueId(), swap.station(), choices, Page.SWAP),
        ArenaCopy.survivalMenuSwapTitle());
  }

  private boolean valid(Player player, Inventory inventory) {
    if (!owns(player.getUniqueId(), inventory)) {
      player.closeInventory();
      return false;
    }
    var menu = (Menu) java.util.Objects.requireNonNull(inventory.getHolder());
    if (Places.at(player)
            .distanceSquared(Places.location(runner.world().world(), menu.station.center()))
        > 36) {
      player.closeInventory();
      return false;
    }
    return true;
  }

  private static boolean utility(Choice choice) {
    return choice.label().startsWith("Repair ") || choice.label().startsWith("Enchant ");
  }

  void boon(Player player, com.shepherdjerred.thestorm.arena.domain.survival.SurvivalPerk boon) {
    var machine =
        runner.map().content().machines().stream()
            .filter(m -> m.type().name().equals(boon.name()))
            .findFirst()
            .orElseThrow();
    var loadout = runner.actions().loadout(player);
    if (loadout.has(boon)) {
      Texts.info(
          player, ArenaCopy.survivalMenuBoonAlreadyEquipped(boon.title(), boon.description()));
      return;
    }
    var choices = new ArrayList<Choice>();
    var price =
        loadout.purchased(boon)
            ? ArenaCopy.survivalMenuBoonFreeSwap()
            : ArenaCopy.survivalMapSignEmeralds(boon.price());
    if (loadout.equipped().size() < 2)
      choices.add(
          new Choice(
              ArenaCopy.survivalMenuBoonEquipChoice(boon.title(), price),
              Material.AMETHYST_SHARD,
              () -> runner.actions().equip(player, boon, java.util.Optional.empty()),
              boon.description()));
    else
      for (var old : com.shepherdjerred.thestorm.arena.domain.survival.SurvivalPerk.values())
        if (loadout.has(old))
          choices.add(
              new Choice(
                  ArenaCopy.survivalMenuBoonReplaceChoice(old.title(), price),
                  Material.AMETHYST_SHARD,
                  () -> runner.actions().equip(player, boon, java.util.Optional.of(old)),
                  boon.description()));
    simple(
        player,
        new Menu(player.getUniqueId(), machine.block(), choices, Page.BOON),
        ArenaCopy.survivalMenuBoonTitle(boon.title()));
    Texts.info(player, ArenaCopy.survivalMenuBoonInfo(boon.description()));
  }

  void augment(Player player) {
    var machine =
        runner.map().content().machines().stream()
            .filter(m -> m.type() == SurvivalContent.MachineType.RUNEFORGE)
            .findFirst()
            .orElseThrow();
    var choices = new ArrayList<Choice>();
    for (var slot :
        List.of(
            org.bukkit.inventory.EquipmentSlot.HAND,
            org.bukkit.inventory.EquipmentSlot.OFF_HAND,
            org.bukkit.inventory.EquipmentSlot.HEAD,
            org.bukkit.inventory.EquipmentSlot.CHEST,
            org.bukkit.inventory.EquipmentSlot.LEGS,
            org.bukkit.inventory.EquipmentSlot.FEET)) {
      var gear = player.getInventory().getItem(slot);
      if (!runner.items().equipment(gear)) continue;
      var identity = runner.items().identity(gear);
      var tier = runner.items().tier(gear);
      choices.add(
          new Choice(
              ArenaCopy.survivalMenuAugmentChoice(
                  slot.name(),
                  runner.items().rarity(gear),
                  SurvivalItems.name(gear.getType()),
                  tier == 3
                      ? ArenaCopy.survivalMenuAugmentMax()
                      : ArenaCopy.survivalMapSignEmeralds(12 * (tier + 1))),
              gear.getType(),
              () -> new SurvivalEquipment(runner).augment(player, slot, identity)));
    }
    simple(
        player,
        new Menu(player.getUniqueId(), machine.block(), choices, Page.AUGMENT),
        ArenaCopy.survivalMenuAugmentTitle());
  }

  private void simple(Player player, Menu menu, String title) {
    var inventory = runner.context().server().createInventory(menu, 9, Component.text(title));
    menu.inventory = inventory;
    fillBank(player, inventory, menu.page, menu.choices);
    player.openInventory(inventory);
  }

  private static int choiceSlot(Menu menu, int index) {
    if (menu.page != Page.CRAFT || index < 3) return index;
    var before = menu.choices.subList(3, index);
    return utility(menu.choices.get(index))
        ? 45 + (int) before.stream().filter(SurvivalMenus::utility).count()
        : 18 + (int) before.stream().filter(c -> !utility(c)).count();
  }
}
