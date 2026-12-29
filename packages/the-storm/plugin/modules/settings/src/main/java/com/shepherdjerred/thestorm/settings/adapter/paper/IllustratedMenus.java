package com.shepherdjerred.thestorm.settings.adapter.paper;

import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.ui.Screen.Action;
import com.shepherdjerred.thestorm.settings.adapter.art.StormMenuPack;
import io.papermc.paper.connection.PlayerGameConnection;
import io.papermc.paper.event.player.PlayerCustomClickEvent;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.function.Consumer;
import java.util.logging.Logger;
import me.chubbyduck.canvas.Canvas;
import me.chubbyduck.canvas.core.atlas.StyledText;
import me.chubbyduck.canvas.core.dialog.GlyphCompiler;
import me.chubbyduck.canvas.core.dialog.PlainCompiler;
import me.chubbyduck.canvas.core.dialog.RenderedDialog;
import me.chubbyduck.canvas.core.render.Renderer;
import me.chubbyduck.canvas.core.session.SessionManager;
import me.chubbyduck.canvas.core.session.SessionPlatform;
import me.chubbyduck.canvas.elements.control.Button;
import me.chubbyduck.canvas.elements.display.Panel;
import me.chubbyduck.canvas.elements.display.Text;
import me.chubbyduck.canvas.elements.layout.Column;
import me.chubbyduck.canvas.elements.layout.Row;
import me.chubbyduck.canvas.layout.Align;
import me.chubbyduck.canvas.pack.CanvasPack;
import me.chubbyduck.canvas.paper.platform.PaperPlatform;
import me.chubbyduck.canvas.paper.platform.SnbtParser;
import me.chubbyduck.canvas.session.OpenMode;
import me.chubbyduck.canvas.session.Session;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.Listener;

/**
 * Embed the Canvas renderer, without installing a global runtime, writing files at startup or
 * accepting a success event for another plugin's pack. Every page opens a fresh static session.
 */
final class IllustratedMenus implements Listener {
  private final PaperPlatform platform;
  private final ModuleContext context;
  private final CompletableFuture<CanvasPack> loading;
  private Optional<SessionManager> sessions = Optional.empty();

  IllustratedMenus(ModuleContext context, StormMenuPack manifest) {
    this.context = context;
    this.platform = new PaperPlatform(context.plugin(), true);
    this.loading =
        context
            .compute()
            .submit(manifest::verifiedAtlas)
            .whenCompleteAsync(
                (pack, failure) -> {
                  if (failure != null) {
                    context.logger().error("Could not build the Storm menu atlas", failure);
                  } else {
                    sessions = Optional.of(manager(pack, platform, context.plugin().getLogger()));
                  }
                },
                context.scheduler().mainThread());
  }

  static SessionManager manager(CanvasPack pack, SessionPlatform platform, Logger logger) {
    return new SessionManager(
        new Renderer(pack.atlas(), pack.registered()::contains),
        new GlyphCompiler(pack.atlas()),
        new PlainCompiler(),
        platform,
        ignored -> StormMenuPack.FIELD_GUIDE,
        logger);
  }

  static Canvas canvas(ScreenPage page, Consumer<Action> choose) {
    var sidebar = Column.builder().width(174).gap(2).align(Align.STRETCH);
    for (var action : page.items()) {
      sidebar.add(button(page, action, choose));
    }
    var details = section(page.title(), page.content().main());
    var stack = Column.builder().gap(5).align(Align.STRETCH).add(details);
    page.content().note().ifPresent(note -> stack.add(section(note.title(), note.body())));
    for (var action : page.navigation()) {
      stack.add(button(page, action, choose));
    }
    var panel = Row.builder().width(Canvas.MAX_WIDTH).gap(6).align(Align.STRETCH);
    if (!page.items().isEmpty()) {
      panel.add(sidebar.build());
    }
    return new Canvas(panel.add(stack.build().grow(1)).build());
  }

  private static Panel section(
      net.kyori.adventure.text.Component title, net.kyori.adventure.text.Component body) {
    var panel = Panel.builder().title(StyledText.fit(title, 168)).gap(3);
    // Canvas's default nine-pixel line pitch can overlap glyphs at GUI scale 3.
    StyledText.wrap(body, 173).forEach(line -> panel.add(Text.of(line)));
    return panel.build();
  }

  private static Button button(ScreenPage page, Action action, Consumer<Action> choose) {
    // A label wider than Canvas's button content area renders outside its clip. Keep the
    // full account name and description available on hover, even on a very long detail row.
    var label = action.label();
    var button = Button.builder().label(StyledText.fit(label, 154)).selected(page.selected(action));
    if (StyledText.width(label) > 154) button.tooltip(label);
    return button.onClick(() -> choose.accept(action)).build();
  }

  boolean open(Player player, ScreenPage page, Consumer<Action> choose) {
    if (sessions.isEmpty()) {
      return false;
    }
    platform.packLoaded(player.getUniqueId());
    if (!platform.supportsGlyphs(player)) {
      return false;
    }
    sessions.get().open(canvas(page, choose), player, OpenMode.FRESH);
    return true;
  }

  @EventHandler
  public void onClick(PlayerCustomClickEvent event) {
    if (!event.getIdentifier().equals(RenderedDialog.ACTION)
        || !(event.getCommonConnection() instanceof PlayerGameConnection connection)) {
      return;
    }
    var response = event.getDialogResponseView();
    var holder = response == null ? event.getTag() : response.payload();
    var fields = holder == null ? null : SnbtParser.fields(holder.string());
    // We never re-render a Canvas session. Only its first render can be current.
    if (fields == null || !"1".equals(fields.get(RenderedDialog.FIELD_NONCE))) {
      return;
    }
    var session = fields.get(RenderedDialog.FIELD_SESSION);
    var action = fields.get(RenderedDialog.FIELD_ACTION);
    var player = connection.getPlayer();
    if (session != null && action != null) {
      context
          .scheduler()
          .runOnMainThread(() ->
              sessions.ifPresent(
                  manager -> manager.handleClick(player.getUniqueId(), session, 1, action, null)));
    }
  }

  void dismiss(Player player) {
    sessions.flatMap(manager -> manager.getCurrentSession(player)).ifPresent(Session::close);
  }

  void forget(UUID player) {
    platform.forget(player);
    sessions.ifPresent(manager -> manager.quit(player));
  }

  void close() {
    loading.cancel(false);
    sessions.ifPresent(manager -> manager.sessions().forEach(Session::close));
    sessions = Optional.empty();
  }
}
