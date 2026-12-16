package com.shepherdjerred.thestorm.mail.adapter.paper;

import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.mail.domain.MailCopy;
import java.util.concurrent.CompletableFuture;
import java.util.function.Consumer;
import net.kyori.adventure.text.Component;
import org.bukkit.entity.Player;

/** Completes letter operations on the main thread and tells the player when one fails. */
final class MainThreadCallbacks {
  private final ModuleContext context;

  MainThreadCallbacks(ModuleContext context) {
    this.context = context;
  }

  /** As {@link #committed}, but the result is dropped when the player has since left. */
  <T> void complete(Player actor, CompletableFuture<T> future, Consumer<T> success) {
    committed(
        actor,
        future,
        value -> {
          if (actor.isOnline()) success.accept(value);
        });
  }

  /** Runs {@code success} on the main thread once {@code future} completes normally. */
  <T> void committed(Player actor, CompletableFuture<T> future, Consumer<T> success) {
    var _ =
        future.whenCompleteAsync(
            (value, failure) -> {
              if (failure != null) {
                context
                    .logger()
                    .error("Letter operation failed for {}", actor.getUniqueId(), failure);
                if (actor.isOnline())
                  actor.sendMessage(Component.text(MailCopy.letterRequestFailed()));
                return;
              }
              success.accept(value);
            },
            context.scheduler().mainThread());
  }
}
