package com.shepherdjerred.thestorm.settings.adapter.paper;

import static java.util.UUID.randomUUID;

import com.shepherdjerred.thestorm.core.expansion.ManagedGameplay;
import com.shepherdjerred.thestorm.core.metrics.DependencyHealth;
import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.players.Humans;
import com.shepherdjerred.thestorm.core.schedule.Cancellable;
import com.shepherdjerred.thestorm.core.settings.SettingsRegistry;
import com.shepherdjerred.thestorm.core.settings.SettingsWebPage;
import com.shepherdjerred.thestorm.core.text.HouseStyle;
import com.shepherdjerred.thestorm.settings.adapter.http.AccountEndpoint;
import com.shepherdjerred.thestorm.settings.adapter.http.AccountHttp;
import com.shepherdjerred.thestorm.settings.adapter.http.AccountLogin;
import com.shepherdjerred.thestorm.settings.adapter.http.AccountPoller;
import com.shepherdjerred.thestorm.settings.domain.SettingsCopy;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.ClickEvent;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.HandlerList;
import org.bukkit.event.Listener;
import org.bukkit.event.player.PlayerJoinEvent;
import org.bukkit.event.player.PlayerQuitEvent;

/** Storm Account's Paper lifecycle and the private sign-in command. */
public final class WebSettings implements Listener, AutoCloseable {

  private static final UUID SYSTEM_ACTOR = new UUID(0L, 0L);
  private final ModuleContext context;
  private final ManagedGameplay gameplay;
  private final AccountLogin login;
  private final AccountHttp http;
  private final AccountSnapshots snapshots;
  private final AccountPoller poller;
  private final Cancellable committed;
  private boolean closed;

  public WebSettings(ModuleContext context, AccountEndpoint endpoint) {
    this.context = context;
    this.gameplay = context.services().require(ManagedGameplay.class);
    this.login = new AccountLogin(endpoint);
    this.http = new AccountHttp(endpoint);
    context
        .services()
        .provide(
            SettingsWebPage.class, new SettingsWebPage(endpoint.settingsPage(), this::lastEnabled));
    var registry = context.services().require(SettingsRegistry.class);
    var settings =
        new AccountPlayerSettings(context.plugin().getServer(), context.scheduler(), registry);
    this.snapshots = new AccountSnapshots(context, settings, http, this::lastEnabled);
    this.committed = registry.onCommitted(snapshots::changed);
    this.poller =
        new AccountPoller(
            http,
            new AccountPoller.Callbacks(
                this::enabled, settings::apply, context.time(), context.logger()),
            DependencyHealth.of(
                context,
                DependencyHealth.Dependency.STORM_ACCOUNT_POLL,
                DependencyHealth.Tolerance.TRANSIENT));
    context.plugin().getServer().getPluginManager().registerEvents(this, context.plugin());
  }

  private CompletableFuture<Boolean> enabled() {
    return gameplay.prime(
        ManagedGameplay.WEB_SETTINGS,
        SYSTEM_ACTOR,
        true,
        failure -> context.logger().warn("Storm Account flag source unavailable"));
  }

  private boolean lastEnabled() {
    return gameplay.cachedEnabled(ManagedGameplay.WEB_SETTINGS, SYSTEM_ACTOR).orElse(false);
  }

  @EventHandler(priority = EventPriority.MONITOR)
  public void onJoin(PlayerJoinEvent event) {
    var player = event.getPlayer();
    if (Humans.isHuman(player)) {
      snapshots.joined(player);
      poller.joined(player.getUniqueId());
    }
  }

  @EventHandler(priority = EventPriority.MONITOR)
  public void onQuit(PlayerQuitEvent event) {
    snapshots.quit(event.getPlayer());
  }

  void sendLink(Player player) {
    var _ =
        enabled()
            .whenCompleteAsync(
                (allowed, failure) -> {
                  if (closed || !player.isOnline()) return;
                  if (failure != null || !Boolean.TRUE.equals(allowed)) {
                    unavailable(player);
                    return;
                  }
                  snapshots.changed(player.getUniqueId());
                  var uri =
                      login.link(player.getUniqueId(), randomUUID(), context.time().instant());
                  player.sendMessage(
                      HouseStyle.info(
                          PlayerSettings.LABEL,
                          Component.text(SettingsCopy.webOpen())
                              .clickEvent(ClickEvent.openUrl(uri))
                              .append(Component.text(" " + SettingsCopy.webExpiry()))));
                },
                context.scheduler().mainThread());
  }

  static void unavailable(Player player) {
    player.sendMessage(
        HouseStyle.error(PlayerSettings.LABEL, Component.text(SettingsCopy.webUnavailable())));
  }

  @Override
  public void close() {
    closed = true;
    HandlerList.unregisterAll(this);
    committed.cancel();
    snapshots.close();
    poller.stop();
    http.close();
  }
}
