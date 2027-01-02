package com.shepherdjerred.thestorm.skylands.adapter.paper;

import com.shepherdjerred.thestorm.core.hud.ActionBarChannel;
import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.players.Humans;
import com.shepherdjerred.thestorm.core.schedule.Cancellable;
import com.shepherdjerred.thestorm.core.settings.SettingsRegistry;
import com.shepherdjerred.thestorm.core.settings.domain.SettingState;
import com.shepherdjerred.thestorm.skylands.app.PlaceTracker;
import com.shepherdjerred.thestorm.skylands.app.PlaceTracker.Notice;
import com.shepherdjerred.thestorm.skylands.app.SkylandsPlaces;
import com.shepherdjerred.thestorm.skylands.app.SkylandsPlaces.Corner;
import com.shepherdjerred.thestorm.skylands.app.SkylandsProgress;
import com.shepherdjerred.thestorm.skylands.domain.SkylandsCopy;
import java.time.Duration;
import java.time.InstantSource;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.function.BiConsumer;
import java.util.function.Function;
import java.util.function.Predicate;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import net.kyori.adventure.title.Title;
import org.bukkit.Location;
import org.bukkit.Sound;
import org.bukkit.World;
import org.bukkit.entity.Entity;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.player.PlayerChangedWorldEvent;
import org.bukkit.event.player.PlayerQuitEvent;

/**
 * Names each Skylands place as a player reaches it, and says quietly when they leave. Follows the
 * player's choice for area messages: a title unless they chose the action bar or nothing.
 */
public final class PlaceNames implements Listener {

  /** The player setting for enter and leave messages, which the towns module owns. */
  static final String SETTING = "towns.area_messages";

  private static final Duration FIRST_LOOK = Duration.ofSeconds(1);
  private static final Duration LOOK = Duration.ofMillis(500);
  private static final Title.Times TIMES =
      Title.Times.times(Duration.ofMillis(400), Duration.ofMillis(2200), Duration.ofMillis(700));
  private static final float VOLUME = 0.35F;
  private static final float PITCH = 0.8F;

  private final PlaceTracker tracker;
  private final SkylandsProgress progress;
  private final InstantSource time;
  private final Voice voice;

  /**
   * What the names are shown and heard through.
   *
   * @param titles shows a player a title
   * @param sounds whether a player hears such cues
   * @param choice where a player sees area messages, as {@link #SETTING} stores it
   */
  record Voice(
      ActionBarChannel actionBars,
      BiConsumer<Player, Title> titles,
      Predicate<UUID> sounds,
      Function<UUID, CompletableFuture<String>> choice) {}

  PlaceNames(PlaceTracker tracker, SkylandsProgress progress, InstantSource time, Voice voice) {
    this.tracker = tracker;
    this.progress = progress;
    this.time = time;
    this.voice = voice;
  }

  /** Starts naming {@code places} to the players in {@code world}, until cancelled. */
  public static Cancellable start(
      ModuleContext context, World world, SkylandsPlaces places, SkylandsProgress progress) {
    var plugin = context.plugin();
    var settings = context.services().require(SettingsRegistry.class);
    var names =
        new PlaceNames(
            new PlaceTracker(places),
            progress,
            context.time(),
            new Voice(
                context.hud().actionBars(),
                Player::showTitle,
                context.hud()::sounds,
                player -> choice(settings, player)));
    plugin.getServer().getPluginManager().registerEvents(names, plugin);
    return context.scheduler().repeatOnMainThread(FIRST_LOOK, LOOK, () -> names.look(world));
  }

  void look(World world) {
    var now = time.millis();
    for (var player : world.getPlayers()) {
      if (player.isDead() || !Humans.isHuman(player)) continue;
      var id = player.getUniqueId();
      tracker.observe(id, corner(position(player)), now).ifPresent(notice -> tell(player, notice));
      tracker.placeOf(id).ifPresentOrElse(at -> progress.at(id, at), () -> progress.left(id));
    }
  }

  /** Takes an {@link Entity} so a player resolves to where they are, never a last-known place. */
  private static Location position(Entity entity) {
    return entity.getLocation();
  }

  private static Corner corner(Location at) {
    return new Corner(at.getBlockX(), at.getBlockY(), at.getBlockZ());
  }

  private void tell(Player player, Notice notice) {
    var _ =
        voice
            .choice()
            .apply(player.getUniqueId())
            .thenAccept(choice -> show(player, notice, choice));
  }

  /** The player's choice; titles when towns, which owns the setting, is not running. */
  private static CompletableFuture<String> choice(SettingsRegistry settings, UUID player) {
    if (settings.active().find(SETTING).isEmpty()) {
      return CompletableFuture.completedFuture("title");
    }
    return settings
        .get(player, SETTING)
        .thenApply(state ->
            switch (state) {
              case SettingState.Available(var value) -> value.text();
              // They have just logged out.
              case SettingState.Unavailable _ -> "off";
            });
  }

  private void show(Player player, Notice notice, String choice) {
    if (choice.equals("off")) return;
    switch (notice) {
      case Notice.Left(var name) -> whisper(player, SkylandsCopy.placeLeaving(name));
      case Notice.Entered entered -> {
        if (choice.equals("actionbar")) whisper(player, line(entered));
        else voice.titles().accept(player, title(entered));
        if (voice.sounds().test(player.getUniqueId())) {
          player.playSound(position(player), Sound.BLOCK_AMETHYST_BLOCK_CHIME, VOLUME, PITCH);
        }
      }
    }
  }

  private void whisper(Player player, String line) {
    voice
        .actionBars()
        .show(player, ActionBarChannel.Source.AREA, Component.text(line, NamedTextColor.GRAY));
  }

  private static String line(Notice.Entered entered) {
    return entered.description().isEmpty()
        ? entered.name()
        : SkylandsCopy.placeLine(entered.name(), entered.description());
  }

  private static Title title(Notice.Entered entered) {
    return Title.title(
        Component.text(
            entered.name(), entered.landmark() ? NamedTextColor.GOLD : NamedTextColor.WHITE),
        Component.text(entered.description(), NamedTextColor.GRAY),
        TIMES);
  }

  @EventHandler(priority = EventPriority.MONITOR)
  void quit(PlayerQuitEvent event) {
    forget(event.getPlayer().getUniqueId());
  }

  @EventHandler(priority = EventPriority.MONITOR)
  void changeWorld(PlayerChangedWorldEvent event) {
    forget(event.getPlayer().getUniqueId());
  }

  private void forget(UUID player) {
    tracker.forget(player);
    progress.left(player);
  }
}
