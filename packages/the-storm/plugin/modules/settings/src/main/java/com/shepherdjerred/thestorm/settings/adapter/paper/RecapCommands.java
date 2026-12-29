package com.shepherdjerred.thestorm.settings.adapter.paper;

import com.mojang.brigadier.arguments.StringArgumentType;
import com.shepherdjerred.thestorm.core.commands.CommandRegistrar;
import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.players.DelegatedCommand;
import com.shepherdjerred.thestorm.core.players.Friends;
import com.shepherdjerred.thestorm.core.players.Humans;
import com.shepherdjerred.thestorm.core.players.IgnoreLookup;
import com.shepherdjerred.thestorm.core.players.PlayerVisibility;
import com.shepherdjerred.thestorm.core.players.Recap;
import com.shepherdjerred.thestorm.core.reset.PlayerResetRegistry;
import com.shepherdjerred.thestorm.core.ui.Screen;
import com.shepherdjerred.thestorm.core.ui.Screen.Action;
import com.shepherdjerred.thestorm.core.ui.StormScreens;
import com.shepherdjerred.thestorm.settings.adapter.db.JooqNews;
import com.shepherdjerred.thestorm.settings.app.News;
import com.shepherdjerred.thestorm.settings.app.News.Mode;
import com.shepherdjerred.thestorm.settings.app.News.Section;
import com.shepherdjerred.thestorm.settings.domain.SettingsCopy;
import io.papermc.paper.command.brigadier.Commands;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Locale;
import java.util.Optional;
import java.util.concurrent.CompletableFuture;
import java.util.function.Consumer;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.ClickEvent;
import org.bukkit.Material;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.player.PlayerJoinEvent;
import org.bukkit.permissions.Permission;
import org.bukkit.permissions.PermissionDefault;

/** Optional current news and mandatory personal receipts, both available in chat and menus. */
public final class RecapCommands implements Listener {
  private static final String HIGHLIGHT = "thestorm.recap.highlight";
  private final ModuleContext context;
  private final NewsPublisher publisher;

  public RecapCommands(ModuleContext context) {
    this.context = context;
    var store = new JooqNews(context.database());
    publisher = new NewsPublisher(context, store);
    context.services().provide(Recap.class, publisher);
    context.services().require(PlayerResetRegistry.class).register("settings", store::reset);
    var manager = context.plugin().getServer().getPluginManager();
    if (manager.getPermission(HIGHLIGHT) == null)
      manager.addPermission(new Permission(HIGHLIGHT, PermissionDefault.OP));
    manager.registerEvents(this, context.plugin());
  }

  public void register(CommandRegistrar registrar) {
    var root =
        Commands.literal("recap")
            .requires(source -> source.getSender() instanceof Player && !DelegatedCommand.active())
            .executes(cmd -> SettingsCommand.asPlayer(cmd, player -> read(player, View.MENU)))
            .then(
                Commands.literal("list")
                    .executes(
                        cmd -> SettingsCommand.asPlayer(cmd, player -> read(player, View.CHAT))))
            .then(
                Commands.literal("highlight")
                    .requires(source -> source.getSender().hasPermission(HIGHLIGHT))
                    .then(
                        Commands.argument("message", StringArgumentType.greedyString())
                            .executes(cmd ->
                                SettingsCommand.asPlayer(
                                    cmd,
                                    player ->
                                        highlight(
                                            player,
                                            StringArgumentType.getString(cmd, "message"))))));
    var prefs =
        Commands.literal("settings")
            .executes(cmd -> SettingsCommand.asPlayer(cmd, player -> read(player, View.SETTINGS)));
    for (var section : Section.values()) {
      var node = Commands.literal(key(section));
      for (var mode : Mode.values()) {
        node.then(
            Commands.literal(key(mode))
                .executes(
                    cmd -> SettingsCommand.asPlayer(cmd, player -> save(player, section, mode))));
      }
      prefs.then(node);
    }
    registrar.register(root.then(prefs).build());
  }

  private static String key(Enum<?> value) {
    return value.name().toLowerCase(Locale.ROOT);
  }

  private void highlight(Player actor, String text) {
    if (text.isBlank() || text.length() > 160 || text.chars().anyMatch(Character::isISOControl)) {
      actor.sendMessage(Component.text(SettingsCopy.recapHighlightSize()));
      return;
    }
    after(
        actor,
        publisher.highlight(actor.getUniqueId(), text),
        done -> actor.sendMessage(Component.text(SettingsCopy.recapPublished())));
  }

  private void save(Player player, Section section, Mode mode) {
    after(
        player,
        publisher.store().mode(player.getUniqueId(), section, mode),
        done -> player.sendMessage(Component.text(SettingsCopy.recapSaved())));
  }

  @EventHandler(priority = EventPriority.MONITOR)
  public void join(PlayerJoinEvent event) {
    var player = event.getPlayer();
    if (Humans.isHuman(player)) read(player, View.LOGIN);
  }

  private enum View {
    LOGIN,
    MENU,
    CHAT,
    SETTINGS
  }

  private void read(Player viewer, View view) {
    var id = viewer.getUniqueId();
    after(
        viewer,
        publisher.store().inbox(id),
        inbox -> {
          if (view == View.SETTINGS) {
            settings(viewer, inbox);
            return;
          }
          var visible = inbox.visible(view == View.LOGIN, item -> eligible(viewer, item));
          switch (view) {
            case LOGIN -> login(viewer, visible);
            case CHAT -> details(viewer, visible);
            case MENU -> menu(viewer, visible);
            case SETTINGS -> throw new IllegalStateException("settings displayed already");
          }
          if (view != View.MENU && !visible.isEmpty())
            after(viewer, publisher.store().seen(id, visible), done -> {});
        });
  }

  private boolean eligible(Player viewer, News entry) {
    var id = viewer.getUniqueId();
    if (entry.town().isPresent()
        && !context
            .services()
            .find(Recap.Audience.class)
            .map(check ->
                check.eligible(
                    id, entry.town().orElseThrow(), entry.managers(), entry.message().nation()))
            .orElse(false)) return false;
    if (entry.section() != Section.FRIENDS) return true;
    var actor = entry.actor();
    var ignore = IgnoreLookup.from(context.services());
    if (ignore.ignores(id, actor) || ignore.ignores(actor, id) || PlayerVisibility.hidden(actor))
      return false;
    if (entry.pendingRequest()) {
      return context
          .services()
          .find(Recap.Pending.class)
          .map(check -> check.requested(actor, id))
          .orElse(false);
    }
    return context
        .services()
        .find(Friends.class)
        .map(friends -> friends.areFriends(id, actor))
        .orElse(false);
  }

  private void login(Player player, List<News> list) {
    var required = list.stream().filter(News::mandatory).toList();
    required.forEach(item -> player.sendMessage(Component.text(detail(player, item))));
    var optional = list.stream().filter(item -> !item.mandatory()).toList();
    if (optional.isEmpty()) return;
    var body = Component.text(SettingsCopy.recapTitle());
    for (var section : Section.values()) {
      var entries = optional.stream().filter(item -> item.section() == section).toList();
      if (entries.isEmpty()) continue;
      var text =
          SettingsCopy.recapLine(label(section), entries.size(), entries.getFirst().detail());
      if (section == Section.FRIENDS) text += online(player);
      body = body.appendNewline().append(Component.text(text));
    }
    player.sendMessage(
        body.appendNewline()
            .append(
                Component.text(SettingsCopy.recapMore())
                    .clickEvent(ClickEvent.runCommand("/recap"))));
  }

  private String online(Player viewer) {
    var visible =
        context.services().find(Friends.class).stream()
            .flatMap(friends -> friends.friendsOf(viewer.getUniqueId()).stream())
            .map(id -> Optional.ofNullable(viewer.getServer().getPlayer(id)))
            .flatMap(Optional::stream)
            .filter(player -> PlayerVisibility.visibleTo(viewer, player))
            .count();
    return visible == 0 ? "" : " " + SettingsCopy.recapFriendsOnline(visible);
  }

  private static String detail(Player viewer, News item) {
    var source = viewer.getServer().getPlayer(item.actor());
    var message = item.detail();
    if (source != null
        && PlayerVisibility.visibleTo(viewer, source)
        && item.section() != Section.SERVER) {
      message = SettingsCopy.recapAuthor(message, source.getName());
    }
    return SettingsCopy.recapWhen(item.when().toString(), message);
  }

  private static void details(Player player, List<News> list) {
    if (list.isEmpty()) player.sendMessage(Component.text(SettingsCopy.recapEmpty()));
    list.forEach(item -> player.sendMessage(Component.text(detail(player, item))));
  }

  private static String summary(News item) {
    var message = item.detail();
    int count = message.codePointCount(0, message.length());
    if (count <= 23) return message;
    return message.substring(0, message.offsetByCodePoints(0, 22)).stripTrailing() + "…";
  }

  private void menu(Player player, List<News> list) {
    var rows = new ArrayList<Action>();
    rows.add(
        new Action(
            "preferences",
            Material.COMPARATOR,
            Component.text(SettingsCopy.recapPrefs()),
            viewer -> read(viewer, View.SETTINGS)));
    for (var entry : list) {
      rows.add(
          new Action(
              "entry-" + entry.sequence(),
              Material.PAPER,
              Component.text(summary(entry)),
              viewer -> {
                if (eligible(viewer, entry)) details(viewer, List.of(entry));
              }));
    }
    show(
        player,
        new Screen(
            Component.text(SettingsCopy.recapTitle()),
            Component.text(list.isEmpty() ? SettingsCopy.recapEmpty() : SettingsCopy.recapMore()),
            rows));
  }

  private void settings(Player player, News.Inbox inbox) {
    var choices = new ArrayList<Action>();
    for (var section : Section.values()) {
      var current = inbox.preference(section).mode();
      choices.add(
          new Action(
              key(section),
              Material.BOOK,
              Component.text(SettingsCopy.recapPreference(label(section), modeLabel(current))),
              viewer -> choose(viewer, section)));
    }
    show(
        player,
        new Screen(
            Component.text(SettingsCopy.recapPrefs()),
            Component.text(SettingsCopy.recapChoose()),
            choices));
  }

  private void choose(Player player, Section section) {
    var options =
        Arrays.stream(Mode.values())
            .map(mode ->
                new Action(
                    key(mode),
                    Material.PAPER,
                    Component.text(modeLabel(mode)),
                    viewer -> save(viewer, section, mode)))
            .toList();
    show(
        player,
        new Screen(
            Component.text(label(section)), Component.text(SettingsCopy.recapChoose()), options));
  }

  private void show(Player player, Screen screen) {
    context.services().require(StormScreens.class).open(player, screen);
  }

  private static String label(Section section) {
    return switch (section) {
      case TOWNS -> SettingsCopy.recapTowns();
      case FRIENDS -> SettingsCopy.recapFriends();
      case SERVER -> SettingsCopy.recapServer();
      case ACCESS -> SettingsCopy.recapAccess();
    };
  }

  private static String modeLabel(Mode mode) {
    return switch (mode) {
      case LOGIN -> SettingsCopy.recapLogin();
      case IMPORTANT -> SettingsCopy.recapImportant();
      case OFF -> SettingsCopy.recapOff();
    };
  }

  private <T> void after(Player player, CompletableFuture<T> future, Consumer<T> success) {
    var _ =
        future.whenCompleteAsync(
            (value, error) -> {
              if (error != null) {
                context.logger().error("Recap operation failed", error);
                if (player.isOnline())
                  player.sendMessage(Component.text(SettingsCopy.recapFailed()));
              } else if (player.isOnline()) success.accept(value);
            },
            context.scheduler().mainThread());
  }
}
