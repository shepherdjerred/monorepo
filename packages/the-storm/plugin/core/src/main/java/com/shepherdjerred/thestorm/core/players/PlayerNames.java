package com.shepherdjerred.thestorm.core.players;

import com.shepherdjerred.thestorm.core.module.ModuleContext;
import java.util.Collection;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;

/**
 * The names players see for a player id. Never a raw UUID: an online player answers with their
 * name, then the {@link PlayerDirectory}'s last-known name, and an id nobody can name is {@link
 * #UNKNOWN}. Display names also apply the nickname the player shows in chat; account names do not,
 * for staff surfaces where the name must be typed back into a command, and for text handed to a
 * model, where a free-form nickname would be untrusted prompt input.
 *
 * <p>Every future completes on the main thread.
 */
public interface PlayerNames {

  /** What a surface shows for a player id that no online player or directory entry names. */
  String UNKNOWN = "Unknown player";

  /** The name chat shows for each of {@code players}, keyed in iteration order. */
  CompletableFuture<Map<UUID, String>> displayNames(Collection<UUID> players);

  /** The account name of each of {@code players}, without nicknames, keyed in iteration order. */
  CompletableFuture<Map<UUID, String>> accountNames(Collection<UUID> players);

  /** The name chat shows for {@code player}: their nickname when they display one. */
  default CompletableFuture<String> displayName(UUID player) {
    return displayNames(List.of(player)).thenApply(names -> names.get(player));
  }

  /** The account name of {@code player}, without a nickname. */
  default CompletableFuture<String> accountName(UUID player) {
    return accountNames(List.of(player)).thenApply(names -> names.get(player));
  }

  /**
   * Names over the module's server, the published {@link PlayerDirectory}, and the {@link
   * Nicknames} chat publishes once it enables.
   */
  static PlayerNames from(ModuleContext context) {
    var services = context.services();
    return new PaperPlayerNames(
        context.plugin().getServer(),
        services.require(PlayerDirectory.class),
        () -> services.find(Nicknames.class),
        context.scheduler().mainThread());
  }
}
