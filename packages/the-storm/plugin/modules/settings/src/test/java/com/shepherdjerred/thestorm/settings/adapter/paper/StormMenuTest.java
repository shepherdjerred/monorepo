package com.shepherdjerred.thestorm.settings.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.shepherdjerred.thestorm.core.schedule.PaperScheduler;
import com.shepherdjerred.thestorm.core.ui.Screen;
import com.shepherdjerred.thestorm.core.ui.Screen.Action;
import com.shepherdjerred.thestorm.core.ui.menu.Menus;
import com.shepherdjerred.thestorm.settings.adapter.art.StormMenuPack;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Objects;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;
import java.util.stream.IntStream;
import me.chubbyduck.canvas.core.dialog.RenderedDialog;
import me.chubbyduck.canvas.core.session.SessionPlatform;
import me.chubbyduck.canvas.paper.platform.SnbtParser;
import me.chubbyduck.canvas.session.OpenMode;
import net.kyori.adventure.audience.Audience;
import net.kyori.adventure.identity.Identity;
import net.kyori.adventure.pointer.Pointers;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.ComponentIteratorType;
import net.kyori.adventure.text.event.ClickEvent;
import org.bukkit.Material;
import org.bukkit.NamespacedKey;
import org.bukkit.event.player.PlayerResourcePackStatusEvent.Status;
import org.junit.jupiter.api.Test;

final class StormMenuTest {
  @Test
  void verifiesTheRuntimeAtlasWithItsLicenseAgainstBothPublishedDigests() {
    var manifest = StormMenuPack.load();
    assertThat(manifest.verifiedAtlas().atlas()).isNotNull();
    var stale = new StormMenuPack("0".repeat(40), manifest.sha256(), manifest.canvasVersion());
    assertThatThrownBy(stale::verifiedAtlas)
        .isInstanceOf(IllegalStateException.class)
        .hasMessageContaining("published resource pack");
  }

  @Test
  void ignoresUnrelatedLoadsAndForgetsThePackOnQuit() {
    var id = StormMenuPack.load().id();
    var first = UUID.randomUUID();
    var second = UUID.randomUUID();
    var packs = new PackAccess(id);
    assertThat(packs.update(first, id, Status.SUCCESSFULLY_LOADED)).isFalse();
    assertThat(packs.offer(first)).isTrue();
    assertThat(packs.offer(first)).isFalse();
    assertThat(packs.update(first, id, Status.SUCCESSFULLY_LOADED)).isFalse();
    assertThat(packs.request(first, false)).isTrue();
    assertThat(packs.update(first, UUID.randomUUID(), Status.SUCCESSFULLY_LOADED)).isFalse();
    assertThat(packs.update(second, id, Status.SUCCESSFULLY_LOADED)).isFalse();
    assertThat(packs.update(first, id, Status.ACCEPTED)).isFalse();
    assertThat(packs.update(first, id, Status.DOWNLOADED)).isFalse();
    assertThat(packs.ready(first)).isFalse();
    assertThat(packs.update(first, id, Status.SUCCESSFULLY_LOADED)).isTrue();
    assertThat(packs.ready(first)).isTrue();
    assertThat(packs.ready(second)).isFalse();
    assertThat(packs.update(first, id, Status.DISCARDED)).isTrue();
    assertThat(packs.ready(first)).isFalse();
    assertThat(packs.update(first, id, Status.SUCCESSFULLY_LOADED)).isFalse();
    assertThat(packs.request(first, false)).isFalse();
    assertThat(packs.request(first, true)).isTrue();
    assertThat(packs.update(first, id, Status.SUCCESSFULLY_LOADED)).isTrue();
    packs.forget(first);
    assertThat(packs.ready(first)).isFalse();
    assertThat(packs.update(first, id, Status.SUCCESSFULLY_LOADED)).isFalse();
  }

  @Test
  void aDeclinedOrFailedPackStaysPlainUntilRequested() {
    var player = UUID.randomUUID();
    for (var status :
        List.of(
            Status.DECLINED, Status.FAILED_DOWNLOAD, Status.FAILED_RELOAD, Status.INVALID_URL)) {
      var pack = UUID.randomUUID();
      var access = new PackAccess(pack);
      assertThat(access.request(player, false)).isTrue();
      assertThat(access.update(player, pack, status)).isTrue();
      assertThat(access.request(player, false)).isFalse();
      assertThat(access.ready(player)).isFalse();
      assertThat(access.request(player, true)).isTrue();
    }
    assertThat(PackAccess.bedrock(player, "GeyserMC")).isTrue();
    assertThat(PackAccess.bedrock(new UUID(0, 42), null)).isTrue();
    assertThat(PackAccess.bedrock(player, "vanilla")).isFalse();
  }

  @Test
  void differentPlayerReplacedViewDoubleClickAndExpiredViewCannotSelect() {
    var now = new AtomicReference<>(Instant.EPOCH);
    var sessions = new ScreenSessions(now::get);
    var player = UUID.randomUUID();
    var stale = sessions.begin(player);
    var current = sessions.begin(player);
    assertThat(sessions.consume(player, stale)).isFalse();
    assertThat(sessions.consume(UUID.randomUUID(), current)).isFalse();
    assertThat(sessions.consume(player, current)).isTrue();
    assertThat(sessions.consume(player, current)).isFalse();
    var expired = sessions.begin(player);
    now.set(expired.expires());
    assertThat(sessions.consume(player, expired)).isFalse();
    var disconnected = sessions.begin(player);
    sessions.forget(player);
    assertThat(sessions.consume(player, disconnected)).isFalse();
  }

  @Test
  void inventoryAndPageControlsUseTheSameActions() {
    try (var fixture = new SettingsFixture()) {
      var player = fixture.server.addPlayer();
      var key = new NamespacedKey(fixture.plugin, "menu_style");
      assertThat(MenuStyle.read(player, key)).isEqualTo(MenuStyle.ILLUSTRATED);
      MenuStyle.INVENTORY.save(player, key);
      assertThat(MenuStyle.read(player, key)).isEqualTo(MenuStyle.INVENTORY);
      var actions =
          IntStream.range(0, 8)
              .mapToObj(index ->
                  new Action(
                      "action" + index,
                      Material.CHEST,
                      Component.text("Chest " + index),
                      viewer -> {}))
              .toList();
      var screen = new Screen(Component.text("Locks"), Component.text("Review 8 locks"), actions);
      assertThatThrownBy(() ->
              new Screen(
                  screen.title(), screen.body(), List.of(actions.getFirst(), actions.getFirst())))
          .isInstanceOf(IllegalArgumentException.class);
      var selected = new AtomicInteger();
      var page = ScreenPage.at(screen, 0, (viewer, next) -> selected.set(next));
      var menus = new Menus(fixture.plugin, new PaperScheduler(fixture.plugin));
      StandardMenus.inventory(
          player, page, menus, (viewer, action) -> action.onSelect().accept(viewer));
      var inventory = player.getOpenInventory().getTopInventory();
      assertThat(Objects.requireNonNull(inventory.getItem(10)).getType()).isEqualTo(Material.CHEST);
      assertThat(Objects.requireNonNull(inventory.getItem(28)).getType()).isEqualTo(Material.ARROW);
      page.navigation().getFirst().onSelect().accept(player);
      assertThat(selected.get()).isOne();
      assertThat(ScreenPage.at(screen, selected.get(), (viewer, next) -> {}).items())
          .containsExactly(actions.getLast());
    }
  }

  @Test
  void realCanvasCompilesClickablePagesAndRejectsTheReplacedSession() {
    try (var fixture = new SettingsFixture()) {
      var player = fixture.server.addPlayer();
      var id = player.getUniqueId();
      var viewer =
          new Audience() {
            @Override
            public Pointers pointers() {
              return Pointers.builder().withStatic(Identity.UUID, id).build();
            }
          };
      var platform = new Capture();
      var manager =
          IllustratedMenus.manager(StormMenuPack.generate(), platform, fixture.plugin.getLogger());
      var result = new ArrayList<String>();
      var action = new Action("review", Material.BOOK, Component.text("Review"), ignored -> {});
      var screen =
          new Screen(
              Component.text("Friends"),
              Component.text("Frog can change your home and use 12 locks."),
              List.of(action));
      var page = ScreenPage.at(screen, 0, (p, index) -> {});
      var canvas = IllustratedMenus.canvas(page, selected -> result.add(selected.id()));
      manager.open(canvas, viewer, OpenMode.FRESH);
      manager.open(canvas, viewer, OpenMode.FRESH);
      assertThat(platform.dialogs).hasSize(2);
      for (var dialog : platform.dialogs) {
        assertThat(dialog.body()).isNotEmpty();
        var payload = Objects.requireNonNull(SnbtParser.fields(firstAction(dialog)));
        assertThat(payload.get(RenderedDialog.FIELD_NONCE)).isEqualTo("1");
        manager.handleClick(
            id,
            Objects.requireNonNull(payload.get(RenderedDialog.FIELD_SESSION)),
            1,
            Objects.requireNonNull(payload.get(RenderedDialog.FIELD_ACTION)),
            null);
      }
      assertThat(result).containsExactly("review");
    }
  }

  private static String firstAction(RenderedDialog dialog) {
    for (var line : dialog.body()) {
      for (var span : line.text().iterable(ComponentIteratorType.DEPTH_FIRST)) {
        var event = span.clickEvent();
        if (event != null && event.payload() instanceof ClickEvent.Payload.Custom custom) {
          assertThat(custom.key()).isEqualTo(RenderedDialog.ACTION);
          return Objects.requireNonNull(custom.nbt()).string();
        }
      }
    }
    throw new AssertionError("No clickable glyph was rendered");
  }

  private static final class Capture implements SessionPlatform {
    private final List<RenderedDialog> dialogs = new ArrayList<>();

    @Override
    public void show(Audience viewer, RenderedDialog dialog) {
      dialogs.add(dialog);
    }

    @Override
    public void close(Audience viewer) {}

    @Override
    public void schedule(Audience viewer, Runnable task) {
      task.run();
    }

    @Override
    public boolean supportsGlyphs(Audience viewer) {
      return true;
    }
  }
}
