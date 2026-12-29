package com.shepherdjerred.thestorm.towns.adapter.paper;

import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.ui.dialog.DialogText;
import com.shepherdjerred.thestorm.core.ui.dialog.Dialogs;
import com.shepherdjerred.thestorm.core.ui.dialog.TextField;
import com.shepherdjerred.thestorm.core.ui.menu.MenuButton;
import com.shepherdjerred.thestorm.core.ui.menu.Menus;
import com.shepherdjerred.thestorm.core.ui.menu.Paging;
import com.shepherdjerred.thestorm.towns.app.TownsState;
import com.shepherdjerred.thestorm.towns.domain.TownsCopy;
import com.shepherdjerred.thestorm.towns.domain.land.ChunkPos;
import com.shepherdjerred.thestorm.towns.domain.land.Claim;
import com.shepherdjerred.thestorm.towns.domain.land.ClaimFlag;
import com.shepherdjerred.thestorm.towns.domain.land.Land;
import com.shepherdjerred.thestorm.towns.domain.town.PlayerRef;
import com.shepherdjerred.thestorm.towns.domain.town.Town;
import com.shepherdjerred.thestorm.towns.domain.town.TownRole;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.Executor;
import java.util.function.Consumer;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import net.kyori.adventure.text.logger.slf4j.ComponentLogger;
import org.bukkit.Material;
import org.bukkit.entity.Player;
import org.bukkit.inventory.Inventory;
import org.bukkit.inventory.ItemStack;

/** Main-thread views over the same claim, town, lock, and plot operations as the commands. */
final class TownSettingsMenus {

  private static final int ROWS = 4;
  private static final int PLAYER_NAME_LENGTH = 32;

  record Actions(TownCommands towns, LockCommands locks, PlotCommands plots) {}

  /** Identity of the claim being edited, kept through menu pages and the name prompt. */
  private record Target(ChunkPos chunk, UUID town) {
    static Target of(Claim claim) {
      return new Target(claim.chunk(), claim.townId());
    }
  }

  final ModuleContext context;
  private final TownsState state;
  private final Names names;
  private final Actions actions;
  private final Menus menus;
  private final Dialogs dialogs;
  private final Executor mainThread;
  private final ComponentLogger logger;

  TownSettingsMenus(ModuleContext context, TownsState state, Names names, Actions actions) {
    this.context = context;
    this.state = state;
    this.names = names;
    this.actions = actions;
    this.menus = context.services().require(Menus.class);
    this.dialogs = new Dialogs(names.server(), context.scheduler(), Duration.ofMinutes(2));
    this.mainThread = context.scheduler().mainThread();
    this.logger = context.logger();
  }

  void town(Player player) {
    var entries = new ArrayList<MenuButton>();
    state
        .townOf(player.getUniqueId())
        .ifPresentOrElse(
            town -> townEntries(player, town, entries),
            () ->
                entries.add(
                    MenuButton.label(
                        icon(
                            Material.CAMPFIRE,
                            TownsCopy.settingsNoTown(),
                            TownsCopy.settingsStartCamp()))));
    entries.add(
        button(
            icon(
                Material.COMPASS,
                TownsCopy.settingsClaimTitle(),
                TownsCopy.settingsOpenCurrentClaim()),
            this::claim));
    entries.add(lockButton());
    entries.add(plotButton(actions.towns().landHere(player)));
    show(player, TownsCopy.settingsTownTitle(), entries, Optional.empty());
  }

  private void townEntries(Player player, Town town, List<MenuButton> entries) {
    var claims = state.claimsOf(town.id());
    entries.add(
        MenuButton.label(
            icon(Material.OAK_SIGN, town.name(), TownsCopy.settingsClaimCount(claims.size()))));
    var shared = claims.stream().filter(c -> c.resident().isEmpty()).toList();
    if (!shared.isEmpty() && manages(player, town)) {
      var withFriends =
          shared.stream().filter(claim -> claim.flags().has(ClaimFlag.FRIENDS)).count();
      var enable = withFriends < shared.size();
      var details =
          icon(
              Material.PLAYER_HEAD,
              TownsCopy.settingsTownFriends(),
              TownsCopy.settingsTownFriendsCount(withFriends, shared.size()),
              enable
                  ? TownsCopy.settingsTownFriendsEnable()
                  : TownsCopy.settingsTownFriendsDisable());
      entries.add(button(details, clicker -> setTownFriends(clicker, town.id(), enable)));
    }
  }

  private void setTownFriends(Player player, UUID townId, boolean enable) {
    var current = state.townOf(player.getUniqueId()).filter(town -> town.id().equals(townId));
    if (current.isEmpty() || !manages(player, current.orElseThrow())) {
      player.sendMessage(Notices.error(TownsCopy.settingsTownChanged()));
      return;
    }
    player.closeInventory();
    actions.towns().friendsEverywhere(player, enable, LandPrompt.menu(context));
  }

  void claim(Player player) {
    var land = actions.towns().landHere(player);
    var entries = new ArrayList<MenuButton>();
    if (!(land instanceof Land.TownLand)) {
      entries.add(
          MenuButton.label(
              icon(
                  Material.OAK_SIGN,
                  TownsCopy.settingsLandHere(),
                  actions.towns().describe(land))));
    }
    state
        .claimAt(TownCommands.chunkOf(player))
        .ifPresent(claim -> claimEntries(player, claim, entries));
    entries.add(lockButton());
    entries.add(plotButton(land));
    show(player, TownsCopy.settingsClaimTitle(), entries, Optional.of(this::town));
  }

  private void claimEntries(Player player, Claim claim, List<MenuButton> entries) {
    var town = state.town(claim.townId()).orElseThrow();
    var edit = manages(player, town);
    var chunk = claim.chunk();
    var heading = TownsCopy.settingsClaimCoordinates(chunk.world(), chunk.x(), chunk.z());
    entries.add(
        MenuButton.label(
            edit
                ? icon(Material.OAK_SIGN, town.name(), heading)
                : icon(
                    Material.OAK_SIGN, town.name(), heading, TownsCopy.settingsClaimReadOnly())));
    for (var flag : ClaimFlag.values()) {
      var on = claim.flags().has(flag);
      var item = ClaimFlagItems.of(flag, on, edit);
      entries.add(
          edit
              ? button(item, clicker -> setClaimFlag(clicker, Target.of(claim), flag, !on))
              : MenuButton.label(item));
    }
    var trust =
        icon(
            Material.PLAYER_HEAD,
            TownsCopy.settingsTrustTitle(),
            TownsCopy.settingsTrustCount(claim.trusted().size()));
    entries.add(
        edit
            ? button(trust, clicker -> trust(clicker, Target.of(claim)))
            : MenuButton.label(trust));
  }

  private void setClaimFlag(Player player, Target target, ClaimFlag flag, boolean on) {
    current(player, target)
        .ifPresent(
            claim -> refresh(player, actions.towns().setFlag(player, flag, on), this::claim));
  }

  private void trust(Player player, Target target) {
    current(player, target)
        .ifPresent(claim -> {
          var previous = inventory(player);
          var _ =
              names
                  .namesOf(claim.trusted())
                  .whenComplete((known, failure) -> {
                    if (!stillOpen(player, previous)) {
                      return;
                    }
                    if (failure != null) {
                      logger.error("Could not load trusted players for {}", target, failure);
                      player.sendMessage(Notices.error(TownsCopy.settingsTrustUnavailable()));
                      return;
                    }
                    current(player, target)
                        .ifPresent(latest -> {
                          if (latest.trusted().equals(claim.trusted())) {
                            trustPage(player, target, known);
                          } else {
                            trust(player, target);
                          }
                        });
                  });
        });
  }

  private void trustPage(Player player, Target target, Map<UUID, String> known) {
    var entries = new ArrayList<MenuButton>();
    entries.add(
        button(
            icon(
                Material.WRITABLE_BOOK,
                TownsCopy.settingsTrustAdd(),
                TownsCopy.settingsTrustAddHint()),
            clicker -> promptTrust(clicker, target)));
    known.entrySet().stream()
        .sorted(Map.Entry.comparingByValue(String.CASE_INSENSITIVE_ORDER))
        .forEach(entry -> {
          var trusted = new PlayerRef(entry.getKey(), entry.getValue());
          entries.add(
              button(
                  icon(Material.PLAYER_HEAD, trusted.name(), TownsCopy.settingsTrustRemoveHint()),
                  clicker -> changeTrust(clicker, target, trusted, false)));
        });
    show(player, TownsCopy.settingsTrustTitle(), entries, Optional.of(this::claim));
  }

  private void promptTrust(Player player, Target target) {
    if (current(player, target).isEmpty()) {
      return;
    }
    dialogs.text(
        player,
        new DialogText(
            TownsCopy.settingsTrustAdd(),
            TownsCopy.settingsTrustPrompt(),
            TownsCopy.settingsTrustSave()),
        new TextField(TownsCopy.settingsTrustPlayer(), "", PLAYER_NAME_LENGTH),
        name -> {
          if (name.isBlank()) {
            player.sendMessage(Notices.error(TownsCopy.settingsTrustEmptyName()));
          } else if (current(player, target).isPresent()) {
            var previous = inventory(player);
            names.resolve(
                player,
                name,
                trusted -> {
                  if (stillOpen(player, previous)) {
                    changeTrust(player, target, trusted, true);
                  }
                });
          }
        });
  }

  private void changeTrust(Player player, Target target, PlayerRef trusted, boolean on) {
    current(player, target)
        .ifPresent(claim ->
            refresh(
                player,
                actions.towns().trust(player, claim.chunk(), trusted, on),
                clicker -> trust(clicker, target)));
  }

  private Optional<Claim> current(Player player, Target target) {
    if (!player.isOnline()) {
      return Optional.empty();
    }
    var claim =
        state
            .claimAt(TownCommands.chunkOf(player))
            .filter(found -> Target.of(found).equals(target));
    if (claim.isPresent()) {
      if (state.town(target.town()).filter(town -> manages(player, town)).isPresent()) {
        return claim;
      }
      player.sendMessage(Notices.error(TownsCopy.settingsClaimReadOnly()));
    } else {
      player.sendMessage(Notices.error(TownsCopy.settingsClaimMoved()));
    }
    return Optional.empty();
  }

  private static boolean manages(Player player, Town town) {
    return town.roleOf(player.getUniqueId()).filter(TownRole::managesClaims).isPresent();
  }

  private MenuButton lockButton() {
    return button(
        icon(Material.TRIPWIRE_HOOK, TownsCopy.settingsLocksTitle(), TownsCopy.settingsLocksHint()),
        actions.locks()::openSettings);
  }

  private MenuButton plotButton(Land land) {
    if (land.underlyingLand() instanceof Land.ParcelLand(var parcel)) {
      var lines = new ArrayList<>(actions.plots().summary(parcel));
      lines.add(TownsCopy.settingsPlotHereHint());
      return button(
          icon(Material.MAP, parcel.definition().name(), lines.toArray(String[]::new)),
          player -> {
            player.closeInventory();
            actions.plots().inspect(player, parcel);
          });
    }
    return button(
        icon(Material.MAP, TownsCopy.settingsPlotsTitle(), TownsCopy.settingsPlotsHint()),
        player -> {
          player.closeInventory();
          actions.plots().list(player);
        });
  }

  private void refresh(Player player, CompletableFuture<Void> saved, Consumer<Player> open) {
    var previous = inventory(player);
    var _ =
        saved.whenCompleteAsync(
            (done, failure) -> {
              if (stillOpen(player, previous)) {
                open.accept(player);
              }
            },
            mainThread);
  }

  private static Inventory inventory(Player player) {
    return player.getOpenInventory().getTopInventory();
  }

  private static boolean stillOpen(Player player, Inventory previous) {
    return player.isOnline() && previous.equals(inventory(player));
  }

  private void show(
      Player player, String title, List<MenuButton> entries, Optional<Consumer<Player>> back) {
    menus.open(
        player,
        new Paging(
            Component.text(title, NamedTextColor.DARK_BLUE),
            ROWS,
            entries,
            back.map(open -> (clicker, click) -> open.accept(clicker)),
            Map.of()),
        0);
  }

  private static MenuButton button(ItemStack item, Consumer<Player> action) {
    return MenuButton.of(item, (player, click) -> action.accept(player));
  }

  private static ItemStack icon(Material material, String title, String... lore) {
    return MenuButton.icon(
        material,
        Component.text(title, NamedTextColor.GOLD),
        java.util.Arrays.stream(lore)
            .map(line -> (Component) Component.text(line, NamedTextColor.GRAY))
            .toList());
  }
}
