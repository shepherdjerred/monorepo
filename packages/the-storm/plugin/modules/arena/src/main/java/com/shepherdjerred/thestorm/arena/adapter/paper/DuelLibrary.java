package com.shepherdjerred.thestorm.arena.adapter.paper;

import static com.shepherdjerred.thestorm.arena.adapter.paper.DuelMenu.icon;
import static net.kyori.adventure.text.format.NamedTextColor.AQUA;
import static net.kyori.adventure.text.format.NamedTextColor.GOLD;
import static net.kyori.adventure.text.format.NamedTextColor.GREEN;
import static net.kyori.adventure.text.format.NamedTextColor.RED;

import com.shepherdjerred.thestorm.arena.app.store.DuelPresets.Entry;
import com.shepherdjerred.thestorm.arena.app.store.DuelPresets.Kind;
import com.shepherdjerred.thestorm.arena.app.store.DuelPresets.Setup;
import com.shepherdjerred.thestorm.arena.domain.ArenaCopy;
import java.util.List;
import java.util.concurrent.CompletableFuture;
import java.util.function.Consumer;
import org.bukkit.Material;
import org.bukkit.entity.Player;

/** Every operation uses the viewer's UUID. Delayed completions cannot replace a newer screen. */
record DuelLibrary(DuelLobby lobby, Player owner, Kind kind) {
  private static final int PAGE_SIZE = 36;
  private static final String LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";

  void browse(Runnable back, Consumer<Entry> load) {
    await(
        lobby.presets().list(owner.getUniqueId(), kind),
        ArenaCopy.wizardLoading(),
        back,
        entries -> list(entries, 0, back, load));
  }

  private DuelMenu page(String title, Runnable back) {
    var page = DuelMenu.draft(lobby, owner, title);
    page.button(45, icon(Material.ARROW, GOLD, ArenaCopy.wizardBack()), _ -> back.run());
    return page;
  }

  private void list(List<Entry> entries, int offset, Runnable back, Consumer<Entry> load) {
    var page =
        page(kind == Kind.KIT ? ArenaCopy.wizardSavedKits() : ArenaCopy.wizardPresets(), back);
    if (entries.isEmpty())
      page.getInventory().setItem(22, icon(Material.PAPER, GOLD, ArenaCopy.wizardEmpty()));
    for (var i = offset; i < Math.min(offset + PAGE_SIZE, entries.size()); i++) {
      var entry = entries.get(i);
      var rules = entry.setup().rules();
      var summary =
          kind == Kind.KIT ? ArenaCopy.wizardInspect() : DuelMenuSetting.SIZE.summary(rules);
      page.button(
          i - offset,
          icon(Material.BOOK, AQUA, entry.label(), summary, DuelMenuSetting.GEAR.summary(rules)),
          _ -> manage(entry, back, load));
    }
    if (offset > 0)
      page.button(
          48,
          icon(Material.ARROW, GOLD, ArenaCopy.duelMenuPrevious()),
          _ -> list(entries, offset - PAGE_SIZE, back, load));
    if (entries.size() > offset + PAGE_SIZE)
      page.button(
          50,
          icon(Material.ARROW, GOLD, ArenaCopy.duelMenuNext()),
          _ -> list(entries, offset + PAGE_SIZE, back, load));
    page.open();
  }

  private void manage(Entry entry, Runnable back, Consumer<Entry> load) {
    Runnable again = () -> browse(back, load);
    var page = page(entry.label(), again);
    page.button(
        20,
        icon(Material.LIME_DYE, GREEN, ArenaCopy.wizardLoad()),
        _ -> {
          try {
            DuelLobby.title(entry.setup().court());
            entry.setup().rules().lobby().custom().forEach(DuelCatalog::build);
          } catch (IllegalArgumentException invalid) {
            DuelTexts.error(owner, ArenaCopy.wizardUnavailable());
            return;
          }
          load.accept(entry);
        });
    page.button(
        22,
        icon(Material.WRITABLE_BOOK, AQUA, ArenaCopy.wizardDuplicateSave()),
        _ -> name(entry.setup(), "", again, _ -> again.run()));
    var title = ArenaCopy.wizardDelete(entry.label());
    page.button(
        24,
        icon(Material.BARRIER, RED, title),
        _ ->
            confirm(
                title,
                again,
                () ->
                    await(
                        lobby.presets().delete(owner.getUniqueId(), kind, entry.label()),
                        ArenaCopy.wizardSaving(),
                        again,
                        _ -> again.run())));
    page.open();
  }

  private void confirm(String title, Runnable back, Runnable accept) {
    var page = page(title, back);
    page.button(
        22, icon(Material.RED_DYE, RED, ArenaCopy.wizardConfirm(), title), _ -> accept.run());
    page.open();
  }

  /** The restricted keyboard keeps all draft and name entry local to this menu. */
  void name(Setup setup, String value, Runnable back, Consumer<String> saved) {
    var page = page(ArenaCopy.wizardName(value), back);
    for (var i = 0; i < LETTERS.length(); i++) {
      var letter = LETTERS.substring(i, i + 1);
      page.button(
          i,
          icon(Material.PAPER, AQUA, letter),
          _ -> {
            if (value.length() < 20) name(setup, value + letter, back, saved);
          });
    }
    if (!value.isEmpty()) {
      page.button(
          47,
          icon(Material.SHEARS, RED, ArenaCopy.wizardErase()),
          _ -> name(setup, value.substring(0, value.length() - 1), back, saved));
      if (value.length() < 20 && !value.endsWith(" "))
        page.button(
            49,
            icon(Material.WHITE_WOOL, GOLD, ArenaCopy.wizardSpace()),
            _ -> name(setup, value + " ", back, saved));
      page.button(
          53,
          icon(Material.LIME_DYE, GREEN, ArenaCopy.wizardConfirm(), value),
          _ -> save(new Entry(kind, value.strip(), setup), false, back, saved));
    }
    page.open();
  }

  private void save(Entry entry, boolean overwrite, Runnable back, Consumer<String> saved) {
    await(
        lobby.presets().save(owner.getUniqueId(), entry, overwrite),
        ArenaCopy.wizardSaving(),
        back,
        ok -> {
          if (ok) {
            DuelTexts.info(owner, ArenaCopy.wizardSaved(entry.label()));
            saved.accept(entry.label());
          } else
            confirm(
                ArenaCopy.wizardOverwrite(entry.label()),
                () -> name(entry.setup(), entry.label(), back, saved),
                () -> save(entry, true, back, saved));
        });
  }

  private <T> void await(
      CompletableFuture<T> action, String title, Runnable back, Consumer<T> done) {
    var wait = page(title, back);
    wait.open();
    var _ =
        action.whenCompleteAsync(
            (data, failure) -> {
              if (failure != null)
                lobby.context().logger().error("Accessing saved duel setups failed", failure);
              if (!owner.isOnline()
                  || DuelMenu.shown(owner.getOpenInventory()) != wait
                  || !owner.hasPermission(ArenaPermissions.PLAY)) return;
              if (failure != null) {
                DuelTexts.error(owner, ArenaCopy.wizardFailed());
                back.run();
              } else done.accept(data);
            },
            lobby.context().mainThread());
  }
}
