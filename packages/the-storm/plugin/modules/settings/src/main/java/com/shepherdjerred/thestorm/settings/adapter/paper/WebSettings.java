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
import java.time.Duration;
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
  private static final Duration SWITCH_CHECK = Duration.ofSeconds(5);
  private final ModuleContext context;
  private final ManagedGameplay gameplay;
  private final AccountLogin login;
  private final AccountHttp http;
  private final AccountSnapshots snapshots;
  private final AccountPoller poller;
  private final SignInCodes codes;
  private final Cancellable switchCheck;
  private final String codePage;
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
    this.codePage = endpoint.codePage();
    this.codes =
        new SignInCodes(
            new SignInCodes.Service(http::code, http::dropCodes),
            context.time(),
            context.scheduler().mainThread(),
            context.logger());
    this.switchCheck =
        context.scheduler().repeatOnMainThread(Duration.ZERO, SWITCH_CHECK, this::checkSwitch);
    context.plugin().getServer().getPluginManager().registerEvents(this, context.plugin());
  }

  /** The service cannot read this flag, so codes given out must be cancelled from here. */
  private void checkSwitch() {
    var _ =
        enabled()
            .whenCompleteAsync(
                (allowed, failure) -> {
                  if (!closed && failure == null) codes.switched(allowed);
                },
                context.scheduler().mainThread());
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
                  if (StormMenu.bedrock(player)) {
                    sendCode(player);
                    return;
                  }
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

  /** Bedrock Edition cannot open a link from chat. */
  private void sendCode(Player player) {
    var link = login.forCode(player.getUniqueId(), randomUUID(), context.time().instant());
    var _ =
        codes
            .ask(player.getUniqueId(), link)
            .thenAccept(answer -> {
              if (closed || !player.isOnline()) return;
              switch (answer) {
                case SignInCodes.Given(var code) ->
                    SignInCodes.lines(player.getName(), codePage, code).stream()
                        .map(line -> HouseStyle.info(PlayerSettings.LABEL, Component.text(line)))
                        .forEach(player::sendMessage);
                case SignInCodes.Wait _ ->
                    player.sendMessage(
                        HouseStyle.error(
                            PlayerSettings.LABEL, Component.text(SettingsCopy.webCodeWait())));
                case SignInCodes.Unavailable _ -> unavailable(player);
              }
            });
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
    switchCheck.cancel();
    snapshots.close();
    poller.stop();
    http.close();
  }
}
