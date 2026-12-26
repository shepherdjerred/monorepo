package com.shepherdjerred.thestorm.tracks.adapter.paper.ui;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.core.text.HouseStyle;
import com.shepherdjerred.thestorm.tracks.adapter.paper.Refusals;
import com.shepherdjerred.thestorm.tracks.adapter.paper.Replies;
import com.shepherdjerred.thestorm.tracks.adapter.paper.UseCases;
import com.shepherdjerred.thestorm.tracks.app.Purchase;
import com.shepherdjerred.thestorm.tracks.app.PurchaseProblem;
import com.shepherdjerred.thestorm.tracks.app.Quote;
import com.shepherdjerred.thestorm.tracks.app.Standings;
import com.shepherdjerred.thestorm.tracks.app.Track;
import com.shepherdjerred.thestorm.tracks.domain.TrackProgress;
import com.shepherdjerred.thestorm.tracks.domain.TracksCopy;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.function.Consumer;
import net.kyori.adventure.text.Component;
import org.bukkit.Server;
import org.bukkit.Sound;
import org.bukkit.entity.Player;
import org.bukkit.inventory.Inventory;

/**
 * The {@code /perks} chest menu: an overview of every track, one track's five levels, and a
 * CONFIRM/CANCEL screen in front of each purchase. Standings load off the main thread and render
 * back on it; purchases go through the same {@code PurchaseService} rules as {@code /perks buy}.
 * Main thread only.
 */
public final class PerkMenus {

  public static final int OVERVIEW_SIZE = 27;

  /** The first track's slot; the rest follow in {@link Track} order. */
  public static final int OVERVIEW_FIRST_TRACK = 11;

  public static final int OVERVIEW_BALANCE = 18;
  public static final int OVERVIEW_HELP = 22;
  public static final int OVERVIEW_CLOSE = 26;

  public static final int TRACK_SIZE = 36;
  public static final int TRACK_BACK = 0;
  public static final int TRACK_HEADER = 4;

  /** Level I's slot; levels II to V follow. */
  public static final int TRACK_FIRST_LEVEL = 11;

  public static final int TRACK_BALANCE = 27;
  public static final int TRACK_BUY = 31;
  public static final int TRACK_CLOSE = 35;

  public static final int CONFIRM_SIZE = 27;
  public static final int CONFIRM_OFFER = 4;
  public static final int CONFIRM = 20;
  public static final int CANCEL = 24;

  private final Server server;
  private final UseCases useCases;
  private final Replies replies;
  private final PerkItems items;
  private final Refusals refusals;

  /** How the menus answer in chat. */
  public record Chat(Replies replies, Refusals refusals) {}

  public PerkMenus(Server server, UseCases useCases, PerkItems items, Chat chat) {
    this.server = server;
    this.useCases = useCases;
    this.replies = chat.replies();
    this.items = items;
    this.refusals = chat.refusals();
  }

  /** Where {@code track}'s card sits in the overview: tracks fill a row in {@link Track} order. */
  public static int overviewSlot(Track track) {
    return OVERVIEW_FIRST_TRACK + List.of(Track.values()).indexOf(track);
  }

  /** Opens the overview once {@code player}'s standings have loaded. */
  public void openOverview(Player player) {
    withStandings(player, standings -> renderOverview(player, standings));
  }

  /** Opens {@code track}'s levels once {@code player}'s standings have loaded. */
  public void openTrack(Player player, Track track) {
    withStandings(player, standings -> renderTrack(player, track, standings));
  }

  /** Routes a click in the top inventory of one of this menu's screens. */
  void click(Player player, PerkMenuHolder holder, int slot) {
    switch (holder) {
      case PerkMenuHolder.Overview overview -> clickOverview(player, overview, slot);
      case PerkMenuHolder.TrackView view -> clickTrack(player, view, slot);
      case PerkMenuHolder.Confirm confirm -> clickConfirm(player, confirm, slot);
    }
  }

  private void withStandings(Player player, Consumer<Standings> render) {
    replies.whenDone(
        useCases.purchases().standings(player.getUniqueId()),
        player,
        result -> {
          if (!player.isOnline()) {
            return;
          }
          switch (result) {
            case Result.Ok<Standings, PurchaseProblem>(var standings) -> render.accept(standings);
            case Result.Err<Standings, PurchaseProblem>(var problem) -> {
              player.closeInventory();
              refusals.tell(player, List.of(problem));
            }
          }
        });
  }

  private void renderOverview(Player player, Standings standings) {
    var slots = new LinkedHashMap<Integer, Track>();
    for (var track : Track.values()) {
      slots.put(overviewSlot(track), track);
    }
    var holder = new PerkMenuHolder.Overview(slots);
    var inventory =
        create(
            holder,
            OVERVIEW_SIZE,
            Component.text(TracksCopy.menuOverviewTitle(), HouseStyle.BRAND));
    for (var entry : slots.entrySet()) {
      inventory.setItem(entry.getKey(), items.card(standings.of(entry.getValue())));
    }
    inventory.setItem(OVERVIEW_BALANCE, items.balance(standings.crystals()));
    inventory.setItem(OVERVIEW_HELP, items.help());
    inventory.setItem(OVERVIEW_CLOSE, items.close());
    show(player, inventory);
  }

  private void renderTrack(Player player, Track track, Standings standings) {
    var standing = standings.of(track);
    var holder = new PerkMenuHolder.TrackView(track);
    var inventory =
        create(
            holder,
            TRACK_SIZE,
            Component.text(TracksCopy.menuTrackTitlePrefix(), HouseStyle.BRAND)
                .append(items.name(track)));
    inventory.setItem(TRACK_BACK, items.back());
    inventory.setItem(TRACK_HEADER, items.header(standing));
    for (var level = 1; level <= Track.MAX_LEVEL; level++) {
      inventory.setItem(TRACK_FIRST_LEVEL + level - 1, items.levelPane(standing, level));
    }
    inventory.setItem(TRACK_BALANCE, items.balance(standings.crystals()));
    inventory.setItem(TRACK_BUY, items.buyButton(standing, standings.crystals()));
    inventory.setItem(TRACK_CLOSE, items.close());
    show(player, inventory);
  }

  private void renderConfirm(Player player, Quote quote) {
    var becomesPrimary =
        useCases.cache().progress(player.getUniqueId()).flatMap(TrackProgress::primary).isEmpty();
    var holder = new PerkMenuHolder.Confirm(quote);
    var inventory =
        create(
            holder,
            CONFIRM_SIZE,
            Component.text(
                TracksCopy.menuConfirmTitle(
                    items.explanations().ranked(quote.track(), quote.level())),
                HouseStyle.BRAND));
    inventory.setItem(CONFIRM_OFFER, items.offer(quote, becomesPrimary));
    inventory.setItem(CONFIRM, items.confirm());
    inventory.setItem(CANCEL, items.cancel());
    show(player, inventory);
  }

  private void clickOverview(Player player, PerkMenuHolder.Overview overview, int slot) {
    var track = overview.trackAt(slot);
    if (track.isPresent()) {
      tick(player);
      openTrack(player, track.get());
    } else if (slot == OVERVIEW_CLOSE) {
      player.closeInventory();
    }
  }

  private void clickTrack(Player player, PerkMenuHolder.TrackView view, int slot) {
    var track = view.track();
    var currentLevel = useCases.cache().level(player.getUniqueId(), track);
    var nextLevelSlot = TRACK_FIRST_LEVEL + currentLevel;
    var nextLevelClicked = slot == nextLevelSlot && slot < TRACK_FIRST_LEVEL + Track.MAX_LEVEL;
    var headerTrainClicked = slot == TRACK_HEADER && currentLevel < Track.MAX_LEVEL;
    if (slot == TRACK_BUY || nextLevelClicked || headerTrainClicked) {
      tick(player);
      quote(player, track);
    } else if (slot == TRACK_BACK) {
      tick(player);
      openOverview(player);
    } else if (slot == TRACK_CLOSE) {
      player.closeInventory();
    }
  }

  /** Prices the next level now, so the confirmation shows what CONFIRM will charge. */
  private void quote(Player player, Track track) {
    replies.whenDone(
        useCases.purchases().quote(player.getUniqueId(), track),
        player,
        result -> {
          if (!player.isOnline()) {
            return;
          }
          switch (result) {
            case Result.Ok<Quote, List<PurchaseProblem>>(var quote) -> renderConfirm(player, quote);
            case Result.Err<Quote, List<PurchaseProblem>>(var problems) -> {
              refuse(player, problems);
              openTrack(player, track);
            }
          }
        });
  }

  private void clickConfirm(Player player, PerkMenuHolder.Confirm confirm, int slot) {
    var track = confirm.quote().track();
    if (slot == CANCEL) {
      tick(player);
      openTrack(player, track);
      return;
    }
    if (slot != CONFIRM || !confirm.start()) {
      return;
    }
    confirm.getInventory().setItem(CONFIRM, items.working());
    replies.whenDone(
        useCases.purchases().buy(player.getUniqueId(), confirm.quote()),
        player,
        result -> {
          if (!player.isOnline()) {
            return;
          }
          bought(player, result);
          // Refresh only a player still looking at this confirmation; never reopen a closed menu.
          if (confirm.getInventory().getViewers().contains(player)) {
            openTrack(player, track);
          }
        });
  }

  private void bought(Player player, Result<Purchase, List<PurchaseProblem>> result) {
    switch (result) {
      case Result.Ok<Purchase, List<PurchaseProblem>>(var purchase) -> {
        var explanations = items.explanations();
        player.sendMessage(
            Replies.success(TracksCopy.commandBought(explanations.offer(purchase.quote()))));
        if (purchase.primary()) {
          player.sendMessage(
              Replies.info(
                  TracksCopy.commandPrimarySet(explanations.name(purchase.quote().track()))));
        }
        player.playSound(player, Sound.UI_TOAST_CHALLENGE_COMPLETE, 0.8f, 1.2f);
      }
      case Result.Err<Purchase, List<PurchaseProblem>>(var problems) -> refuse(player, problems);
    }
  }

  private void refuse(Player player, List<PurchaseProblem> problems) {
    refusals.tell(player, problems);
    player.playSound(player, Sound.ENTITY_VILLAGER_NO, 0.6f, 1.0f);
  }

  private Inventory create(PerkMenuHolder holder, int size, Component title) {
    var inventory = server.createInventory(holder, size, title);
    holder.bind(inventory);
    return inventory;
  }

  /** Fills the empty slots and opens {@code inventory} for {@code player}. */
  private void show(Player player, Inventory inventory) {
    for (var slot = 0; slot < inventory.getSize(); slot++) {
      if (inventory.getItem(slot) == null) {
        inventory.setItem(slot, items.filler());
      }
    }
    player.openInventory(inventory);
  }

  private static void tick(Player player) {
    player.playSound(player, Sound.UI_BUTTON_CLICK, 0.5f, 1.1f);
  }
}
