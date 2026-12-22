package com.shepherdjerred.thestorm.skills.adapter.paper.ui;

import com.shepherdjerred.thestorm.skills.adapter.integrations.XpMultipliers;
import com.shepherdjerred.thestorm.skills.adapter.paper.SkillRuntime;
import com.shepherdjerred.thestorm.skills.domain.AbilityRules;
import com.shepherdjerred.thestorm.skills.domain.ActiveAbility;
import com.shepherdjerred.thestorm.skills.domain.Experience;
import com.shepherdjerred.thestorm.skills.domain.PerkDefinition;
import com.shepherdjerred.thestorm.skills.domain.PerkKind;
import com.shepherdjerred.thestorm.skills.domain.Skill;
import com.shepherdjerred.thestorm.skills.domain.SkillLoadout;
import com.shepherdjerred.thestorm.skills.domain.SkillPerkCatalog;
import com.shepherdjerred.thestorm.skills.domain.SkillTier;
import com.shepherdjerred.thestorm.skills.domain.SkillsCopy;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.Material;
import org.bukkit.entity.Player;
import org.bukkit.inventory.Inventory;
import org.bukkit.inventory.ItemStack;

/** Renders and handles clicks for the 54-slot Skill Detail Chest GUI. */
final class SkillDetailView {

  static final int SIZE = 54;
  static final int BACK_SLOT = 0;
  private static final int HEADER_SLOT = 4;
  private static final int ABILITY_ROW_START = 11;
  private static final int PASSIVE_ROW_START = 20;
  private static final int SPEC1_ROW_START = 29;
  private static final int SPEC2_ROW_START = 38;

  private final SkillRuntime runtime;
  private final SkillFx fx;

  SkillDetailView(SkillRuntime runtime, SkillFx fx) {
    this.runtime = runtime;
    this.fx = fx;
  }

  void open(Player player, Skill skill) {
    var id = player.getUniqueId();
    var progress = runtime.progress(id);
    int level = progress.level(skill);
    var loadout = runtime.loadout(id, skill);
    var abilities = AbilityRules.forSkill(skill);
    var spec1 = SkillPerkCatalog.specializationsFor(skill, PerkKind.SPECIALIZATION_1);
    var spec2 = SkillPerkCatalog.specializationsFor(skill, PerkKind.SPECIALIZATION_2);

    var abilitySlots = new LinkedHashMap<Integer, String>();
    for (int i = 0; i < abilities.size(); i++) {
      abilitySlots.put(ABILITY_ROW_START + i, abilities.get(i).id());
    }
    var spec1Slots = new LinkedHashMap<Integer, String>();
    for (int i = 0; i < spec1.size(); i++) {
      spec1Slots.put(SPEC1_ROW_START + i, spec1.get(i).id());
    }
    var spec2Slots = new LinkedHashMap<Integer, String>();
    for (int i = 0; i < spec2.size(); i++) {
      spec2Slots.put(SPEC2_ROW_START + i, spec2.get(i).id());
    }

    var holder = new SkillMenuHolder.Detail(skill, abilitySlots, spec1Slots, spec2Slots);
    var title =
        Component.text(
            SkillsCopy.menuDetailTitle(skill.displayName(), level),
            SkillSay.categoryColor(skill.category()));
    var inv = runtime.context().plugin().getServer().createInventory(holder, SIZE, title);
    holder.bind(inv);

    inv.setItem(BACK_SLOT, MenuItems.backButton());
    inv.setItem(HEADER_SLOT, headerItem(player, skill, level));
    populateAbilities(inv, skill, level, loadout);
    populatePassives(inv, skill, level);
    var detailState = new DetailState(skill, level, loadout);
    populateSpecs(inv, PerkKind.SPECIALIZATION_1, spec1, detailState);
    populateSpecs(inv, PerkKind.SPECIALIZATION_2, spec2, detailState);

    player.openInventory(inv);
  }

  private record DetailState(Skill skill, int level, SkillLoadout loadout) {}

  void handleClick(
      Player player, SkillMenuHolder.Detail holder, int rawSlot, Runnable openOverview) {
    if (rawSlot == BACK_SLOT) {
      fx.onMenuClick(player);
      openOverview.run();
      return;
    }
    var abilityId = holder.abilitySlots().get(rawSlot);
    if (abilityId != null) {
      equipAbility(player, holder.skill(), abilityId);
      return;
    }
    var spec1Id = holder.spec1Slots().get(rawSlot);
    if (spec1Id != null) {
      equipSpec(player, holder.skill(), PerkKind.SPECIALIZATION_1, spec1Id);
      return;
    }
    var spec2Id = holder.spec2Slots().get(rawSlot);
    if (spec2Id != null) {
      equipSpec(player, holder.skill(), PerkKind.SPECIALIZATION_2, spec2Id);
    }
  }

  private void equipAbility(Player player, Skill skill, String abilityId) {
    var ability = AbilityRules.byId(abilityId).orElse(null);
    if (ability == null || ability.skill() != skill) {
      return;
    }
    int level = runtime.level(player.getUniqueId(), skill);
    if (level < ability.unlockLevel()) {
      player.sendMessage(
          SkillSay.error(SkillsCopy.commandUnlocksAt(ability.name(), ability.unlockLevel())));
      return;
    }
    var current = runtime.loadout(player.getUniqueId(), skill);
    var updated = new SkillLoadout(ability.id(), current.specTier1(), current.specTier2());
    saveLoadoutAndRefresh(
        player, skill, updated, SkillsCopy.menuDetailEquippedAbility(ability.name()));
  }

  private void equipSpec(Player player, Skill skill, PerkKind kind, String perkId) {
    var perk = SkillPerkCatalog.byId(perkId).orElse(null);
    if (perk == null || perk.skill() != skill || perk.kind() != kind) {
      return;
    }
    int level = runtime.level(player.getUniqueId(), skill);
    if (level < perk.unlockLevel()) {
      player.sendMessage(
          SkillSay.error(SkillsCopy.commandUnlocksAt(perk.name(), perk.unlockLevel())));
      return;
    }
    var current = runtime.loadout(player.getUniqueId(), skill);
    var updated =
        kind == PerkKind.SPECIALIZATION_1
            ? new SkillLoadout(current.equippedActive(), perk.id(), current.specTier2())
            : new SkillLoadout(current.equippedActive(), current.specTier1(), perk.id());
    saveLoadoutAndRefresh(player, skill, updated, SkillsCopy.menuDetailEquippedSpec(perk.name()));
  }

  private void saveLoadoutAndRefresh(
      Player player, Skill skill, SkillLoadout updated, String confirmation) {
    fx.onMenuClick(player);
    var _ =
        runtime
            .updateLoadout(player.getUniqueId(), skill, updated)
            .whenCompleteAsync(
                (_, failure) -> {
                  if (!player.isOnline()) {
                    return;
                  }
                  if (failure != null) {
                    player.sendMessage(SkillSay.error(SkillsCopy.menuDetailLoadoutSaveFailed()));
                    return;
                  }
                  player.sendMessage(SkillSay.success(confirmation));
                  open(player, skill);
                },
                runtime.context().scheduler().mainThread());
  }

  private ItemStack headerItem(Player player, Skill skill, int level) {
    var tier = SkillTier.forLevel(level);
    long xp = runtime.progress(player.getUniqueId()).experience().getOrDefault(skill, 0L);
    var lore = new ArrayList<Component>();
    lore.add(MenuItems.line(skill.summary(), NamedTextColor.GRAY));
    lore.add(MenuItems.line(SkillsCopy.menuCardTier(tier.displayName()), SkillSay.tierColor(tier)));
    lore.add(
        MenuItems.line(
            SkillsCopy.menuCardLevel(level, Experience.MAX_LEVEL), NamedTextColor.WHITE));
    if (level < Experience.MAX_LEVEL) {
      lore.add(
          SkillSay.progressBarComponent(
              Experience.progressFraction(xp),
              SkillSay.DEFAULT_BAR_WIDTH,
              SkillSay.categoryColor(skill.category())));
      lore.add(
          MenuItems.line(
              SkillsCopy.menuDetailXpToNext(
                  Experience.xpIntoLevel(xp), Experience.xpForNextLevel(xp)),
              NamedTextColor.GRAY));
    } else {
      lore.add(MenuItems.line(SkillsCopy.menuDetailMaxLevel(), NamedTextColor.GOLD));
    }
    appendMultiplierLines(player, skill, lore);
    return MenuItems.of(
        SkillSay.skillIcon(skill),
        Component.text(
            SkillsCopy.menuDetailHeaderTitle(skill.displayName(), skill.titleNoun()),
            SkillSay.categoryColor(skill.category())),
        lore);
  }

  private void appendMultiplierLines(Player player, Skill skill, List<Component> lore) {
    runtime
        .context()
        .services()
        .find(XpMultipliers.class)
        .ifPresent(multipliers -> {
          var preview = multipliers.preview(player, skill);
          lore.add(
              MenuItems.line(
                  SkillsCopy.menuDetailXpRate(String.format(Locale.ROOT, "%.2f", preview.total())),
                  NamedTextColor.AQUA));
          for (var entry : preview.factors().entrySet()) {
            String formatted =
                entry.getKey().equals("arena")
                    ? SkillsCopy.menuDetailXpFactorMult(
                        entry.getKey(), String.format(Locale.ROOT, "%.2f", entry.getValue()))
                    : SkillsCopy.menuDetailXpFactorPct(
                        entry.getKey(),
                        String.format(Locale.ROOT, "%.0f", entry.getValue() * 100.0));
            lore.add(MenuItems.line(formatted, NamedTextColor.DARK_AQUA));
          }
          for (var boost : preview.boosts().entrySet()) {
            var label =
                SkillsCopy.menuDetailXpBoost(
                    boost.getKey(), String.format(Locale.ROOT, "%.2f", boost.getValue()));
            lore.add(MenuItems.line(label, NamedTextColor.DARK_AQUA));
          }
        });
  }

  private void populateAbilities(Inventory inv, Skill skill, int level, SkillLoadout loadout) {
    inv.setItem(
        9,
        MenuItems.of(
            Material.BLAZE_POWDER,
            Component.text(SkillsCopy.menuDetailAbilitiesTitle(), NamedTextColor.GOLD),
            List.of(MenuItems.line(SkillsCopy.menuDetailAbilitiesLore(), NamedTextColor.GRAY))));
    var effective =
        AbilityRules.effectiveActive(skill, level, loadout).map(ActiveAbility::id).orElse(null);
    var abilities = AbilityRules.forSkill(skill);
    for (int i = 0; i < abilities.size(); i++) {
      var ability = abilities.get(i);
      inv.setItem(
          ABILITY_ROW_START + i, abilityItem(ability, level, ability.id().equals(effective)));
    }
  }

  private static ItemStack abilityItem(ActiveAbility ability, int level, boolean equipped) {
    boolean unlocked = level >= ability.unlockLevel();
    var material =
        equipped ? Material.NETHER_STAR : (unlocked ? Material.BLAZE_ROD : Material.GRAY_DYE);
    var color =
        equipped ? NamedTextColor.GOLD : (unlocked ? NamedTextColor.GREEN : NamedTextColor.GRAY);
    var status =
        equipped
            ? MenuItems.line(SkillsCopy.menuDetailEquipped(), NamedTextColor.GOLD)
            : (unlocked
                ? MenuItems.line(SkillsCopy.menuDetailClickEquip(), NamedTextColor.GREEN)
                : MenuItems.line(
                    SkillsCopy.menuDetailUnlocksAtLv(ability.unlockLevel()), NamedTextColor.RED));
    var lore =
        List.of(
            MenuItems.line(ability.description(), NamedTextColor.GRAY),
            MenuItems.line(
                SkillsCopy.menuDetailAbilityTiming(
                    AbilityRules.durationSeconds(level), AbilityRules.cooldownSeconds(level)),
                NamedTextColor.AQUA),
            status);
    return MenuItems.of(material, Component.text(ability.name(), color), lore, equipped);
  }

  private void populatePassives(Inventory inv, Skill skill, int level) {
    inv.setItem(
        18,
        MenuItems.of(
            Material.BOOK,
            Component.text(SkillsCopy.menuDetailPassivesTitle(), NamedTextColor.GREEN),
            List.of(MenuItems.line(SkillsCopy.menuDetailPassivesLore(), NamedTextColor.GRAY))));
    var passives = SkillPerkCatalog.constantFor(skill);
    for (int i = 0; i < passives.size(); i++) {
      var perk = passives.get(i);
      boolean unlocked = level >= perk.unlockLevel();
      var material = unlocked ? Material.LIME_DYE : Material.GRAY_DYE;
      var color = unlocked ? NamedTextColor.GREEN : NamedTextColor.GRAY;
      var lore = new ArrayList<Component>();
      lore.add(MenuItems.line(perk.description(), NamedTextColor.GRAY));
      if (unlocked) {
        lore.add(
            MenuItems.line(
                SkillsCopy.menuDetailPassiveBonus(
                    SkillPerkCatalog.formattedBonus(perk.id(), level)),
                NamedTextColor.GREEN));
      } else {
        lore.add(
            MenuItems.line(
                SkillsCopy.menuDetailUnlocksAtLv(perk.unlockLevel()), NamedTextColor.RED));
      }
      inv.setItem(
          PASSIVE_ROW_START + i, MenuItems.of(material, Component.text(perk.name(), color), lore));
    }
  }

  private void populateSpecs(
      Inventory inv, PerkKind kind, List<PerkDefinition> specs, DetailState state) {
    boolean isTier1 = kind == PerkKind.SPECIALIZATION_1;
    int labelSlot = isTier1 ? 27 : 36;
    int startSlot = isTier1 ? SPEC1_ROW_START : SPEC2_ROW_START;
    String selectedId = isTier1 ? state.loadout().specTier1() : state.loadout().specTier2();
    int level = state.level();
    inv.setItem(
        labelSlot,
        MenuItems.of(
            isTier1 ? Material.ENCHANTED_BOOK : Material.AMETHYST_CLUSTER,
            Component.text(
                isTier1 ? SkillsCopy.menuDetailSpec1Title() : SkillsCopy.menuDetailSpec2Title(),
                NamedTextColor.LIGHT_PURPLE),
            List.of(MenuItems.line(SkillsCopy.menuDetailSpecLore(), NamedTextColor.GRAY))));
    for (int i = 0; i < specs.size(); i++) {
      var perk = specs.get(i);
      inv.setItem(startSlot + i, specItem(perk, level, perk.id().equals(selectedId)));
    }
  }

  private static ItemStack specItem(PerkDefinition perk, int level, boolean equipped) {
    boolean unlocked = level >= perk.unlockLevel();
    var material =
        equipped ? Material.AMETHYST_SHARD : (unlocked ? Material.ENDER_PEARL : Material.GRAY_DYE);
    var color =
        equipped
            ? NamedTextColor.GOLD
            : (unlocked ? NamedTextColor.LIGHT_PURPLE : NamedTextColor.GRAY);
    var status =
        equipped
            ? MenuItems.line(SkillsCopy.menuDetailEquipped(), NamedTextColor.GOLD)
            : (unlocked
                ? MenuItems.line(SkillsCopy.menuDetailClickEquip(), NamedTextColor.GREEN)
                : MenuItems.line(
                    SkillsCopy.menuDetailUnlocksAtLv(perk.unlockLevel()), NamedTextColor.RED));
    var lore =
        List.of(
            MenuItems.line(perk.description(), NamedTextColor.GRAY),
            MenuItems.line(
                SkillsCopy.menuDetailSpecBonus(SkillPerkCatalog.formattedBonus(perk.id(), level)),
                NamedTextColor.AQUA),
            status);
    return MenuItems.of(material, Component.text(perk.name(), color), lore, equipped);
  }
}
