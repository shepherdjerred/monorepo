package com.shepherdjerred.thestorm.arena.adapter.paper;

import static net.kyori.adventure.text.format.NamedTextColor.AQUA;
import static net.kyori.adventure.text.format.NamedTextColor.GOLD;
import static net.kyori.adventure.text.format.NamedTextColor.GRAY;
import static net.kyori.adventure.text.format.NamedTextColor.GREEN;
import static net.kyori.adventure.text.format.NamedTextColor.RED;

import com.shepherdjerred.thestorm.arena.domain.ArenaCopy;
import com.shepherdjerred.thestorm.arena.domain.duel.Duel;
import com.shepherdjerred.thestorm.arena.domain.duel.DuelRules;
import com.shepherdjerred.thestorm.arena.domain.duel.FairKit;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.function.Consumer;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import net.kyori.adventure.text.format.TextDecoration;
import org.bukkit.Material;
import org.bukkit.entity.Player;
import org.bukkit.inventory.Inventory;
import org.bukkit.inventory.InventoryHolder;
import org.bukkit.inventory.InventoryView;
import org.bukkit.inventory.ItemFlag;
import org.bukkit.inventory.ItemStack;
import org.jspecify.annotations.Nullable;

/** Server-owned actions are scoped to one viewer and the exact roster and rules they saw. */
final class DuelMenu implements InventoryHolder {
  private enum Page {
    BROWSE,
    ROSTER,
    INVITE,
    KITS
  }

  private static final int PAGE_SIZE = 36;
  private final DuelLobby lobby;
  private final Player owner;
  private final String arena;
  private final Page page;
  private final Optional<Duel> match;
  private final Optional<DuelRules> rules;
  private final Map<UUID, Duel.Team> players;
  private final Inventory inventory;
  private final Map<Integer, Consumer<Boolean>> actions = new HashMap<>();

  private DuelMenu(DuelLobby lobby, Player owner, String arena, Page page) {
    this(lobby, owner, arena, page, "");
  }

  private DuelMenu(DuelLobby lobby, Player owner, String arena, Page page, String kitTitle) {
    this.lobby = lobby;
    this.owner = owner;
    this.arena = arena;
    this.page = page;
    match =
        (page == Page.BROWSE || page == Page.KITS)
            ? Optional.empty()
            : lobby.court(arena).current();
    rules = match.map(Duel::rules);
    players = match.map(Duel::players).orElseGet(Map::of);
    var title =
        switch (page) {
          case BROWSE -> ArenaCopy.duelMenuBrowse();
          case ROSTER -> ArenaCopy.duelMenuTitle(DuelLobby.title(arena));
          case INVITE -> ArenaCopy.duelMenuInvite();
          case KITS -> kitTitle;
        };
    inventory =
        owner.getServer().createInventory(this, match.isEmpty() ? 36 : 54, Component.text(title));
  }

  @Override
  public Inventory getInventory() {
    return inventory;
  }

  static @Nullable DuelMenu shown(InventoryView view) {
    var top = view.getTopInventory();
    return top != null && top.getHolder() instanceof DuelMenu menu ? menu : null;
  }

  static void refreshViewer(Player viewer, Duels changed) {
    var view = shown(viewer.getOpenInventory());
    if (view != null) view.refresh(changed);
  }

  private void refresh(Duels changed) {
    if (page == Page.KITS && !changed.running()) return;
    if (changed.enrolled(owner.getUniqueId())) {
      if (changed.running()) owner.closeInventory();
      else lobby.menu(owner, changed.id());
    } else if (match.isEmpty()) {
      create(lobby, owner, arena);
    } else if (arena.equals(changed.id())) {
      if (changed.running()
          || !match.equals(changed.current())
          || !DuelLobby.visible(match.orElseThrow(), owner)) owner.closeInventory();
      else lobby.menu(owner, arena);
    }
  }

  void click(Player viewer, int slot, boolean backwards) {
    var action = actions.get(slot);
    if (action == null || !owner.equals(viewer)) return;
    var current = match.isPresent() ? lobby.court(arena).current() : Optional.<Duel>empty();
    if (!match.equals(current)
        || !rules.equals(current.map(Duel::rules))
        || !players.equals(current.map(Duel::players).orElseGet(Map::of))
        || current.filter(d -> d.phase() != Duel.Phase.LOBBY).isPresent()) {
      viewer.closeInventory();
      lobby.menu(viewer);
      return;
    }
    action.accept(backwards);
  }

  static void create(DuelLobby lobby, Player player, String preferred) {
    var free = lobby.free().stream().map(Duels::id).toList();
    var selected = free.contains(preferred) ? preferred : DuelLobby.RANDOM;
    var view = new DuelMenu(lobby, player, selected, Page.BROWSE);
    var slot = 1;
    for (var site : DuelCourt.sites()) {
      view.site(slot, site);
      slot += 2;
    }
    if (free.isEmpty()) {
      view.inventory.setItem(13, icon(Material.BARRIER, GRAY, ArenaCopy.duelFullHouse()));
    } else {
      view.selection(slot, DuelLobby.RANDOM, ArenaCopy.duelMenuRandom());
      view.formats(10, "public");
      view.formats(19, "private");
      view.inventory.setItem(
          31,
          icon(
              mapIcon(selected),
              GOLD,
              ArenaCopy.duelMenuVenue(DuelLobby.title(selected)),
              ArenaCopy.duelMenuHostHint()));
    }
    view.previewButton(35);
    player.openInventory(view.inventory);
  }

  private static Material mapIcon(String id) {
    return switch (id) {
      case "the-pit" -> Material.CHISELED_STONE_BRICKS;
      case DuelLobby.DEFAULT -> Material.CUT_COPPER;
      case "fort-ember" -> Material.NETHER_BRICKS;
      case DuelLobby.RANDOM -> Material.ENDER_PEARL;
      default -> throw new IllegalArgumentException("Unknown duel arena " + id);
    };
  }

  private void site(int slot, DuelCourt.Site site) {
    var id = site.id();
    var court = lobby.court(id);
    var current = court.current();
    var dimensions = ArenaCopy.duelMenuDimensions(site.width(), site.depth());
    if (current.isEmpty()) {
      selection(slot, id, dimensions, ArenaCopy.duelMenuSizes());
      return;
    }
    var game = current.orElseThrow();
    var title = DuelLobby.title(id);
    if (lobby.spectators().watchable(owner, court)) {
      button(
          slot,
          icon(Material.SPYGLASS, AQUA, title, dimensions, ArenaCopy.duelMenuWatch()),
          _ -> lobby.spectators().spectate(owner, id));
      return;
    }
    if (game.phase() != Duel.Phase.LOBBY || !DuelLobby.visible(game, owner)) {
      inventory.setItem(
          slot, icon(Material.GRAY_DYE, GRAY, title, dimensions, ArenaCopy.duelMenuOccupied()));
      return;
    }
    var summary =
        ArenaCopy.duelMenuRosterHint(
            lobby.name(game.host()),
            DuelCommands.sizeName(game.size()),
            game.gear() == Duel.Gear.FAIR
                ? FairEquipment.label(game.rules().kit())
                : DuelMenuSetting.GEAR.display(game.rules()));
    var count = ArenaCopy.duelMenuCount(game.players().size(), game.size().playersPerTeam() * 2);
    var flag =
        game.rules().visibility() == Duel.Visibility.PUBLIC
            ? Material.LIME_BANNER
            : Material.PURPLE_BANNER;
    button(
        slot,
        icon(flag, AQUA, title, dimensions, summary, count, ArenaCopy.duelMenuReview()),
        _ -> lobby.menu(owner, id));
  }

  private void selection(int slot, String id, String... hints) {
    var title = DuelLobby.title(id);
    if (arena.equals(id)) {
      var selected = icon(mapIcon(id), GREEN, ArenaCopy.duelMenuChosen(title), hints);
      selected.editMeta(meta -> meta.setEnchantmentGlintOverride(true));
      inventory.setItem(slot, selected);
    } else {
      var details = new ArrayList<>(Arrays.asList(hints));
      details.add(ArenaCopy.duelMenuChoose());
      button(
          slot,
          icon(mapIcon(id), GOLD, title, details.toArray(String[]::new)),
          _ -> create(lobby, owner, id));
    }
  }

  private void formats(int slot, String visibility) {
    var open = visibility.equals("public");
    var access = open ? ArenaCopy.duelMenuPublicHint() : ArenaCopy.duelMenuPrivateHint();
    inventory.setItem(
        slot - 1,
        icon(
            open ? Material.BELL : Material.TRIPWIRE_HOOK,
            GOLD,
            open ? ArenaCopy.duelMenuPublic() : ArenaCopy.duelMenuPrivate(),
            access));
    for (var size : Duel.Size.values()) {
      for (var gear : new Duel.Gear[] {Duel.Gear.FAIR, Duel.Gear.BYO}) {
        var preset = DuelRules.defaults(size, gear).with("visibility", visibility);
        boolean fair = gear == Duel.Gear.FAIR;
        var label =
            ArenaCopy.duelMenuCreate(
                DuelCommands.sizeName(size), DuelMenuSetting.GEAR.display(preset));
        var item =
            icon(
                presetIcon(size, fair),
                open ? AQUA : GOLD,
                label,
                ArenaCopy.duelMenuVenue(DuelLobby.title(arena)),
                access,
                fair ? ArenaCopy.duelMenuFairHint() : ArenaCopy.duelMenuByoHint());
        button(slot, item, _ -> lobby.host(owner, preset, arena));
        slot += 2;
      }
    }
  }

  private static Material presetIcon(Duel.Size size, boolean fair) {
    if (size == Duel.Size.ONE) return fair ? Material.IRON_SWORD : Material.DIAMOND_SWORD;
    return fair ? Material.IRON_AXE : Material.DIAMOND_AXE;
  }

  static void roster(DuelLobby lobby, Player player, String arena, Duel duel) {
    var view = new DuelMenu(lobby, player, arena, Page.ROSTER);
    var host = duel.host().equals(player.getUniqueId());
    var header =
        ArenaCopy.duelMenuLobby(
            lobby.name(duel.host()), DuelMenuSetting.VISIBILITY.display(duel.rules()));
    view.inventory.setItem(
        4,
        icon(mapIcon(arena), GOLD, header, ArenaCopy.duelMenuCheck(), ArenaCopy.duelMenuChanges()));
    view.team(duel, Duel.Team.RED);
    view.team(duel, Duel.Team.BLUE);
    view.seats(duel, Duel.Team.RED, 19);
    view.seats(duel, Duel.Team.BLUE, 25);
    if (duel.contains(player.getUniqueId())) view.membership(duel, host);
    else
      view.button(
          45, icon(Material.ARROW, GOLD, ArenaCopy.duelMenuBrowseBack()), _ -> lobby.menu(player));
    for (var setting : DuelMenuSetting.values()) view.rule(setting, duel.rules(), host);
    view.previewButton(53);
    view.button(
        49,
        icon(Material.COMPASS, AQUA, ArenaCopy.duelMenuRefresh()),
        _ -> lobby.menu(player, arena));
    player.openInventory(view.inventory);
  }

  private void seats(Duel duel, Duel.Team team, int start) {
    var red = team == Duel.Team.RED;
    var occupied = players.entrySet().stream().filter(e -> e.getValue() == team).toList();
    for (var i = 0; i < duel.size().playersPerTeam(); i++) {
      var slot = start + (red ? i : -i);
      if (i < occupied.size()) {
        var player = occupied.get(i).getKey();
        inventory.setItem(slot, seat(player, duel.isReady(player), red));
      } else {
        var label = ArenaCopy.duelMenuRoster(DuelLobby.teamName(team));
        button(
            slot,
            icon(Material.LIGHT_GRAY_STAINED_GLASS_PANE, GRAY, label),
            _ -> lobby.join(owner, team, arena));
      }
    }
  }

  private ItemStack seat(UUID player, boolean ready, boolean red) {
    var team = red ? Material.RED_STAINED_GLASS_PANE : Material.BLUE_STAINED_GLASS_PANE;
    return icon(
        ready ? Material.LIME_STAINED_GLASS_PANE : team,
        ready ? GREEN : GRAY,
        lobby.name(player),
        ready ? ArenaCopy.duelReady() : ArenaCopy.duelUnready());
  }

  private void membership(Duel duel, boolean host) {
    var ready = duel.isReady(owner.getUniqueId());
    button(
        13,
        icon(
            ready ? Material.ORANGE_DYE : Material.LIME_DYE,
            ready ? GOLD : GREEN,
            ready ? ArenaCopy.duelUnready() : ArenaCopy.duelReady(),
            ArenaCopy.duelMenuWaiting()),
        _ -> lobby.ready(owner, !ready));
    if (host) {
      button(
          47,
          icon(
              Material.WRITABLE_BOOK,
              GOLD,
              ArenaCopy.duelMenuInvite(),
              ArenaCopy.duelMenuInviteHint()),
          _ -> invitePage(0));
    }
    button(
        51,
        icon(Material.BARRIER, RED, host ? ArenaCopy.duelMenuCancel() : ArenaCopy.duelMenuLeave()),
        _ -> lobby.leave(owner));
  }

  private void team(Duel duel, Duel.Team team) {
    var red = team == Duel.Team.RED;
    var names = new ArrayList<>(lobby.roster(duel, team));
    var full = names.size() == duel.size().playersPerTeam();
    var mine = players.get(owner.getUniqueId()) == team;
    while (names.size() < duel.size().playersPerTeam()) names.add(ArenaCopy.duelMenuOpen());
    if (mine || full) names.add(mine ? ArenaCopy.duelMenuSeat() : ArenaCopy.duelMenuFull());
    var name = DuelLobby.teamName(team);
    var item =
        icon(
            red ? Material.RED_BANNER : Material.BLUE_BANNER,
            red ? RED : AQUA,
            mine || full ? name : ArenaCopy.duelMenuRoster(name),
            names.toArray(String[]::new));
    var slot = red ? 10 : 16;
    inventory.setItem(slot, item);
    if (!mine && !full) actions.put(slot, _ -> lobby.join(owner, team, arena));
  }

  private void rule(DuelMenuSetting setting, DuelRules current, boolean host) {
    var locked = setting.locked(current);
    var hint =
        locked
            ? setting == DuelMenuSetting.KIT
                ? ArenaCopy.duelMenuKitLocked()
                : ArenaCopy.duelMenuDisabled()
            : host ? ArenaCopy.duelMenuSwitch() : ArenaCopy.duelMenuHost();
    inventory.setItem(
        setting.slot,
        icon(
            locked ? Material.GRAY_DYE : setting.icon,
            locked ? GRAY : AQUA,
            setting.summary(current),
            hint));
    if (host && !locked) {
      actions.put(
          setting.slot, backwards -> lobby.set(owner, setting, setting.next(current, backwards)));
    }
  }

  private void previewButton(int slot) {
    button(slot, icon(Material.BOOK, AQUA, ArenaCopy.duelMenuKits()), _ -> kitList());
  }

  private void kitList() {
    var view = new DuelMenu(lobby, owner, arena, Page.KITS, ArenaCopy.duelMenuKits());
    var slots = new int[] {2, 3, 4, 5, 6, 11, 12, 13, 14, 15};
    var index = 0;
    for (var kit : FairKit.values()) {
      var supplies = FairEquipment.of(kit).supplies();
      var type = supplies.isEmpty() ? Material.LEATHER_CHESTPLATE : supplies.getFirst().getType();
      view.button(
          slots[index++],
          icon(type, AQUA, FairEquipment.label(kit), ArenaCopy.duelMenuOpenKit()),
          _ -> kitPreview(kit));
    }
    view.button(
        31,
        icon(Material.ARROW, GOLD, ArenaCopy.duelMenuBack()),
        _ -> {
          if (match.isPresent()) lobby.menu(owner, arena);
          else create(lobby, owner, arena);
        });
    owner.openInventory(view.inventory);
  }

  private void kitPreview(FairKit kit) {
    var view =
        new DuelMenu(
            lobby, owner, arena, Page.KITS, ArenaCopy.duelMenuKitTitle(FairEquipment.label(kit)));
    var kitItems = FairEquipment.of(kit);
    var slot = 2;
    for (var armor : kitItems.armor()) view.inventory.setItem(slot++, armor);
    if (kitItems.shield()) view.inventory.setItem(6, ItemStack.of(Material.SHIELD));
    slot = 10;
    for (var item : kitItems.inventory()) view.inventory.setItem(slot++, item);
    view.button(31, icon(Material.ARROW, GOLD, ArenaCopy.duelMenuKits()), _ -> kitList());
    owner.openInventory(view.inventory);
  }

  private void invitePage(int offset) {
    var guests = lobby.invitees(owner);
    var view = new DuelMenu(lobby, owner, arena, Page.INVITE);
    if (guests.isEmpty())
      view.inventory.setItem(22, icon(Material.PAPER, GRAY, ArenaCopy.duelMenuNone()));
    for (var i = offset; i < Math.min(guests.size(), offset + PAGE_SIZE); i++) {
      var name = guests.get(i).getName();
      view.button(
          9 + i - offset,
          icon(Material.PLAYER_HEAD, AQUA, ArenaCopy.duelMenuSend(name)),
          _ -> {
            lobby.invite(owner, name);
            lobby.menu(owner);
          });
    }
    if (offset > 0)
      view.button(
          45,
          icon(Material.ARROW, AQUA, ArenaCopy.duelMenuPrevious()),
          _ -> invitePage(offset - PAGE_SIZE));
    if (guests.size() > offset + PAGE_SIZE)
      view.button(
          53,
          icon(Material.ARROW, AQUA, ArenaCopy.duelMenuNext()),
          _ -> invitePage(offset + PAGE_SIZE));
    view.button(49, icon(Material.COMPASS, GOLD, ArenaCopy.duelMenuBack()), _ -> lobby.menu(owner));
    owner.openInventory(view.inventory);
  }

  private void button(int slot, ItemStack icon, Consumer<Boolean> action) {
    inventory.setItem(slot, icon);
    actions.put(slot, action);
  }

  private static ItemStack icon(Material type, NamedTextColor color, String title, String... lore) {
    var icon = ItemStack.of(type);
    icon.editMeta(meta -> {
      meta.addItemFlags(ItemFlag.HIDE_ATTRIBUTES);
      meta.displayName(text(title, color).decorate(TextDecoration.BOLD));
      meta.lore(Arrays.stream(lore).map(line -> text(line, GRAY)).toList());
    });
    return icon;
  }

  private static Component text(String line, NamedTextColor color) {
    return Component.text(line, color).decoration(TextDecoration.ITALIC, false);
  }
}
