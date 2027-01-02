package com.shepherdjerred.thestorm.arena.adapter.paper;

import static com.shepherdjerred.thestorm.arena.adapter.paper.DuelMenu.icon;
import static net.kyori.adventure.text.format.NamedTextColor.AQUA;
import static net.kyori.adventure.text.format.NamedTextColor.GOLD;
import static net.kyori.adventure.text.format.NamedTextColor.GREEN;
import static net.kyori.adventure.text.format.NamedTextColor.RED;

import com.shepherdjerred.thestorm.arena.app.store.DuelPresets;
import com.shepherdjerred.thestorm.arena.domain.ArenaCopy;
import com.shepherdjerred.thestorm.arena.domain.duel.Duel;
import com.shepherdjerred.thestorm.arena.domain.duel.DuelItem;
import com.shepherdjerred.thestorm.arena.domain.duel.DuelRules;
import com.shepherdjerred.thestorm.arena.domain.duel.FairKit;
import java.util.Map;
import java.util.function.Consumer;
import org.bukkit.Material;
import org.bukkit.entity.Player;

/** Purely local draft until the final click. No court reservation, invitation or announcement. */
final class DuelWizard {
  private final DuelLobby lobby;
  private final Player owner;
  private String arena;
  private DuelRules rules = DuelRules.defaults(Duel.Size.ONE, Duel.Gear.FAIR);
  private String name = "";

  DuelWizard(DuelLobby lobby, Player owner, String arena) {
    this.lobby = lobby;
    this.owner = owner;
    this.arena = arena;
  }

  DuelMenu page(String title, Runnable back) {
    var page = DuelMenu.draft(lobby, owner, title);
    page.button(45, icon(Material.ARROW, GOLD, ArenaCopy.wizardBack()), _ -> back.run());
    page.button(
        53, icon(Material.BARRIER, RED, ArenaCopy.wizardCancel()), _ -> owner.closeInventory());
    return page;
  }

  private static void next(DuelMenu page, Runnable action) {
    page.button(49, icon(Material.LIME_DYE, GREEN, ArenaCopy.wizardNext()), _ -> action.run());
  }

  void presets() {
    new DuelLibrary(lobby, owner, DuelPresets.Kind.MATCH)
        .browse(
            () -> DuelMenu.create(lobby, owner, arena),
            entry -> {
              arena = entry.setup().court();
              rules = entry.setup().rules();
              name = entry.label();
              review();
            });
  }

  private void courts() {
    var view = page(ArenaCopy.duelMenuBrowse(), () -> DuelMenu.create(lobby, owner, arena));
    int i = 10;
    for (var site : DuelCourt.sites()) {
      var id = site.id();
      if (lobby.court(id).current().isEmpty()) {
        view.button(
            i,
            icon(
                DuelMenu.mapIcon(id),
                AQUA,
                DuelLobby.title(id),
                ArenaCopy.duelMenuDimensions(site.width(), site.depth())),
            _ -> choose(id));
      } else
        view.getInventory()
            .setItem(
                i,
                icon(Material.GRAY_DYE, GOLD, DuelLobby.title(id), ArenaCopy.duelMenuOccupied()));
      i += 2;
    }
    view.button(
        16,
        icon(Material.ENDER_PEARL, AQUA, ArenaCopy.duelCourtRandom()),
        _ -> choose(DuelLobby.RANDOM));
    view.open();
  }

  private void choose(String id) {
    arena = id;
    format();
  }

  void format() {
    var view = page(ArenaCopy.wizardFormat(), this::courts);
    view.getInventory().setItem(4, icon(DuelMenu.mapIcon(arena), GOLD, DuelLobby.title(arena)));
    view.button(
        20,
        icon(
            Material.TOTEM_OF_UNDYING,
            AQUA,
            DuelMenuSetting.SIZE.summary(rules),
            ArenaCopy.duelMenuSwitch()),
        backwards -> edit(DuelMenuSetting.SIZE, backwards, this::format));
    view.button(
        24,
        icon(
            Material.TRIPWIRE_HOOK,
            AQUA,
            DuelMenuSetting.VISIBILITY.summary(rules),
            rules.visibility() == Duel.Visibility.PUBLIC
                ? ArenaCopy.duelMenuPublicHint()
                : ArenaCopy.duelMenuPrivateHint(),
            ArenaCopy.duelMenuSwitch()),
        backwards -> edit(DuelMenuSetting.VISIBILITY, backwards, this::format));
    next(view, this::equipment);
    view.open();
  }

  private void edit(DuelMenuSetting field, boolean backwards, Runnable refresh) {
    rules = rules.with(field.key(), field.next(rules, backwards));
    refresh.run();
  }

  void equipment() {
    var view = page(ArenaCopy.wizardGear(), this::format);
    view.getInventory().setItem(4, icon(Material.PAPER, GOLD, DuelMenuSetting.GEAR.summary(rules)));
    view.button(
        19,
        icon(Material.IRON_SWORD, AQUA, ArenaCopy.duelMenuGearFair(), ArenaCopy.duelMenuFairHint()),
        _ -> pickKit(false));
    view.button(
        22,
        icon(
            Material.DIAMOND_SWORD, AQUA, ArenaCopy.duelMenuGearByo(), ArenaCopy.duelMenuByoHint()),
        _ -> {
          rules = rules.with("gear", "byo");
          options();
        });
    view.button(
        25,
        icon(Material.CRAFTING_TABLE, AQUA, ArenaCopy.wizardCustom(), ArenaCopy.wizardSame()),
        _ -> custom());
    if (rules.gear() == Duel.Gear.CUSTOM)
      view.button(
          34,
          icon(Material.BOOK, GREEN, ArenaCopy.wizardInspect()),
          _ -> editor(rules.lobby().custom(), ""));
    next(view, this::options);
    view.open();
  }

  private void custom() {
    var view = page(ArenaCopy.wizardCustom(), this::equipment);
    view.button(
        19,
        icon(Material.CRAFTING_TABLE, GREEN, ArenaCopy.wizardCreate()),
        _ -> editor(Map.of(), ""));
    view.button(
        21,
        icon(Material.HOPPER, AQUA, ArenaCopy.wizardImport(), ArenaCopy.wizardImportHint()),
        _ -> importGear());
    view.button(
        23,
        icon(Material.IRON_SWORD, AQUA, ArenaCopy.wizardDuplicate(ArenaCopy.duelMenuGearFair())),
        _ -> pickKit(true));
    view.button(
        25,
        icon(Material.CHEST, GOLD, ArenaCopy.wizardSavedKits()),
        _ ->
            new DuelLibrary(lobby, owner, DuelPresets.Kind.KIT)
                .browse(
                    this::custom,
                    entry -> editor(entry.setup().rules().lobby().custom(), entry.label())));
    view.open();
  }

  private void importGear() {
    if (!lobby.court(DuelLobby.DEFAULT).admit(owner)) return;
    var contents = new java.util.HashMap<Integer, DuelItem>();
    int skipped = 0;
    for (var slot = 0; slot <= 40; slot++) {
      var item = owner.getInventory().getItem(slot);
      if (item == null || item.isEmpty()) continue;
      var recipe = DuelCatalog.read(slot, item);
      if (recipe.isPresent()) contents.put(slot, recipe.orElseThrow());
      else skipped++;
    }
    if (skipped > 0) DuelTexts.info(owner, ArenaCopy.wizardSkipped(skipped));
    editor(contents, "");
  }

  private void editor(Map<Integer, DuelItem> items, String label) {
    new DuelKitEditor(this, items, label).open();
  }

  void saveKit(Map<Integer, DuelItem> items, String label, Runnable back, Consumer<String> saved) {
    var setup = new DuelPresets.Setup(arena, rules.withKit(items));
    new DuelLibrary(lobby, owner, DuelPresets.Kind.KIT).name(setup, label, back, saved);
  }

  void apply(Map<Integer, DuelItem> items) {
    rules = rules.withKit(items);
    options();
  }

  private void pickKit(boolean copy) {
    var view = page(ArenaCopy.duelMenuKits(), copy ? this::custom : this::equipment);
    int slot = 11;
    for (var kit : FairKit.values()) {
      var supplies = FairEquipment.of(kit).supplies();
      var item = supplies.isEmpty() ? Material.LEATHER_CHESTPLATE : supplies.getFirst().getType();
      view.button(
          slot++,
          icon(item, AQUA, FairEquipment.label(kit), ArenaCopy.duelMenuOpenKit()),
          _ -> preview(kit, copy));
      if (slot == 16) slot = 20;
    }
    view.open();
  }

  private void preview(FairKit kit, boolean copy) {
    var items = DuelCatalog.copy(kit);
    var page =
        preview(items, ArenaCopy.duelMenuKitTitle(FairEquipment.label(kit)), () -> pickKit(copy));
    page.button(
        49,
        icon(
            Material.LIME_DYE,
            GREEN,
            copy ? ArenaCopy.wizardDuplicate(FairEquipment.label(kit)) : ArenaCopy.wizardSelect()),
        _ -> {
          if (copy) editor(items, "");
          else {
            rules = rules.with("gear", "fair").with("kit", kit.id());
            options();
          }
        });
    page.open();
  }

  private DuelMenu preview(Map<Integer, DuelItem> items, String title, Runnable back) {
    var page = page(title, back);
    items.forEach((slot, item) ->
        page.getInventory().setItem(DuelKitEditor.position(slot), DuelCatalog.build(slot, item)));
    return page;
  }

  static void inspect(DuelLobby lobby, Player viewer, String arena, Duel game) {
    var page =
        new DuelWizard(lobby, viewer, arena)
            .preview(
                game.rules().lobby().custom(),
                ArenaCopy.wizardInspect(),
                () -> lobby.menu(viewer, arena));
    page.button(
        53, icon(Material.BARRIER, RED, ArenaCopy.duelMenuBrowseBack()), _ -> lobby.menu(viewer));
    page.open();
  }

  void options() {
    var view = page(ArenaCopy.wizardRules(), this::equipment);
    int slot = 10;
    for (var setting : DuelMenuSetting.values()) {
      if (setting == DuelMenuSetting.SIZE
          || setting == DuelMenuSetting.GEAR
          || setting == DuelMenuSetting.KIT
          || setting == DuelMenuSetting.VISIBILITY) continue;
      if (setting.locked(rules))
        view.getInventory()
            .setItem(
                slot, icon(Material.GRAY_DYE, GOLD, setting.label, ArenaCopy.duelMenuDisabled()));
      else
        view.button(
            slot,
            icon(setting.icon, AQUA, setting.summary(rules), ArenaCopy.duelMenuSwitch()),
            backwards -> edit(setting, backwards, this::options));
      slot = slot == 16 ? 28 : slot + 2;
    }
    next(view, this::review);
    view.open();
  }

  private void review() {
    var view = page(ArenaCopy.wizardReview(), this::options);
    view.button(
        10,
        icon(
            DuelMenu.mapIcon(arena),
            AQUA,
            venue(),
            DuelMenuSetting.SIZE.summary(rules),
            DuelMenuSetting.VISIBILITY.summary(rules)),
        _ -> format());
    var gear =
        rules.gear() == Duel.Gear.FAIR
            ? FairEquipment.label(rules.kit())
            : DuelMenuSetting.GEAR.display(rules);
    view.button(
        13,
        icon(Material.IRON_SWORD, AQUA, gear, ArenaCopy.duelMenuOpenKit()),
        _ -> {
          if (rules.gear() == Duel.Gear.BYO) equipment();
          else
            preview(
                    rules.gear() == Duel.Gear.CUSTOM
                        ? rules.lobby().custom()
                        : DuelCatalog.copy(rules.kit()),
                    gear,
                    this::review)
                .open();
        });
    view.button(
        16,
        icon(
            Material.CLOCK,
            AQUA,
            ArenaCopy.wizardRules(),
            java.util.Arrays.stream(DuelMenuSetting.values())
                .filter(field -> !field.locked(rules))
                .map(field -> field.summary(rules))
                .toArray(String[]::new)),
        _ -> options());
    view.button(
        31,
        icon(Material.WRITABLE_BOOK, GOLD, ArenaCopy.wizardSave()),
        _ ->
            new DuelLibrary(lobby, owner, DuelPresets.Kind.MATCH)
                .name(
                    new DuelPresets.Setup(arena, rules),
                    name,
                    this::review,
                    saved -> {
                      name = saved;
                      review();
                    }));
    view.button(
        49,
        icon(
            Material.LIME_BANNER,
            GREEN,
            ArenaCopy.duelMenuCreate(DuelCommands.sizeName(rules.size()), gear),
            venue(),
            DuelMenuSetting.VISIBILITY.display(rules)),
        _ -> lobby.host(owner, rules, arena));
    view.open();
  }

  private String venue() {
    return ArenaCopy.duelMenuVenue(DuelLobby.title(arena));
  }
}
