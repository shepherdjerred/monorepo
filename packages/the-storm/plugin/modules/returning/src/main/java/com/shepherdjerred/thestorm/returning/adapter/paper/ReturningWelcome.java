package com.shepherdjerred.thestorm.returning.adapter.paper;

import static java.nio.charset.StandardCharsets.UTF_8;

import com.shepherdjerred.thestorm.core.expansion.ManagedGameplay;
import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.players.Humans;
import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.mail.app.Letters;
import com.shepherdjerred.thestorm.returning.app.LegacyPlayers;
import com.shepherdjerred.thestorm.returning.app.Welcomes;
import com.shepherdjerred.thestorm.returning.domain.ReturningConfig;
import com.shepherdjerred.thestorm.returning.domain.ReturningCopy;
import com.shepherdjerred.thestorm.returning.domain.WelcomeBack;
import com.shepherdjerred.thestorm.towns.app.HeritageRead;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.player.PlayerJoinEvent;

/**
 * Welcomes each legacy player back once, on their first join while {@link
 * ManagedGameplay#RETURNING_WELCOME} is on for them: a letter from The Storm, then the same welcome
 * in chat.
 *
 * <p>The welcome is recorded in {@link Welcomes} only after the letter is posted, and chat shows it
 * only after it is recorded, so a player never sees it twice. If the flag cannot be read, the
 * letter is refused or the record fails, the next join tries again. A retry reuses the letter id so
 * it can finish recording a welcome without posting a second letter.
 */
public final class ReturningWelcome implements Listener {

  /**
   * What the welcome reads and writes.
   *
   * @param legacy who is a legacy player
   * @param welcomes who was welcomed
   * @param letters where the letter goes
   * @param limits the letter length and mailbox limits
   * @param heritage the player's towns
   * @param gameplay the rollout flags
   */
  public record Ports(
      LegacyPlayers legacy,
      Welcomes welcomes,
      Letters letters,
      Letters.Limits limits,
      HeritageRead heritage,
      ManagedGameplay gameplay) {}

  private final ModuleContext context;
  private final Ports ports;
  private final WelcomeMessages messages;
  private final Set<UUID> inFlight = ConcurrentHashMap.newKeySet();

  public ReturningWelcome(ModuleContext context, Ports ports, ReturningConfig config) {
    this.context = context;
    this.ports = ports;
    this.messages = new WelcomeMessages(config);
  }

  @EventHandler(priority = EventPriority.MONITOR)
  void onJoin(PlayerJoinEvent event) {
    var player = event.getPlayer();
    var id = player.getUniqueId();
    if (!Humans.isHuman(player) || !ports.legacy().isLegacy(id) || !inFlight.add(id)) {
      return;
    }
    var _ =
        due(id)
            .whenCompleteAsync(
                (due, failure) -> {
                  if (failure != null) {
                    inFlight.remove(id);
                    context.logger().warn("Could not check the welcome back for {}", id, failure);
                    return;
                  }
                  if (due.isEmpty() || !player.isOnline()) {
                    inFlight.remove(id);
                    return;
                  }
                  welcome(player, due.orElseThrow());
                },
                context.scheduler().mainThread());
  }

  /**
   * Whether {@code player} is due a welcome, and if so whether it mentions the OG title. An
   * unreadable welcome flag fails, so the next join tries again; an unreadable title flag leaves
   * the title line out.
   */
  private CompletableFuture<Optional<Boolean>> due(UUID player) {
    var gameplay = ports.gameplay();
    return ports
        .welcomes()
        .welcomed(player)
        .thenCompose(welcomed ->
            welcomed
                ? CompletableFuture.completedFuture(false)
                : gameplay.enabled(ManagedGameplay.RETURNING_WELCOME, player))
        .thenCompose(enabled ->
            !enabled
                ? CompletableFuture.completedFuture(Optional.<Boolean>empty())
                : gameplay
                    .enabled(ManagedGameplay.LEGACY_TITLES, player)
                    .exceptionally(failure -> false)
                    .thenApply(Optional::of));
  }

  /** Main thread: writes the welcome, posts the letter, records it, then shows it in chat. */
  private void welcome(Player player, boolean ogTitle) {
    var id = player.getUniqueId();
    var towns = ports.heritage().townsOf(id);
    var plan =
        WelcomeBack.plan(
            player.getName(),
            ports.legacy().profile(id),
            ogTitle,
            WelcomeBack.Town.of(names(towns.owned()), names(towns.reclaimable())));
    var sections = messages.sections(plan);
    var chat = messages.chat(sections);
    var now = context.time().instant();
    var letter =
        new Letters.Letter(
            UUID.nameUUIDFromBytes(("the-storm:returning-welcome:" + id).getBytes(UTF_8)),
            Letters.SERVER,
            ReturningCopy.welcomeSender(),
            id,
            WelcomeMessages.letter(sections, ports.limits().maxLength()),
            now,
            false);
    var _ =
        ports
            .letters()
            .post(letter, ports.limits())
            .thenCompose(posted ->
                switch (posted) {
                  case Result.Err<UUID, String>(var error) ->
                      CompletableFuture.completedFuture(Optional.of(error));
                  case Result.Ok<UUID, String> _ ->
                      ports
                          .welcomes()
                          .record(id, now)
                          .thenApply(ignored -> Optional.<String>empty());
                })
            .whenCompleteAsync(
                (refused, failure) -> {
                  inFlight.remove(id);
                  if (failure != null) {
                    context.logger().error("Could not welcome {} back", id, failure);
                    return;
                  }
                  if (refused.isPresent()) {
                    context
                        .logger()
                        .warn("Welcome letter to {} was refused: {}", id, refused.orElseThrow());
                    return;
                  }
                  if (player.isOnline()) {
                    chat.forEach(player::sendMessage);
                  }
                },
                context.scheduler().mainThread());
  }

  private static List<String> names(List<HeritageRead.TownRef> towns) {
    return towns.stream().map(HeritageRead.TownRef::displayName).toList();
  }
}
