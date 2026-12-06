package com.shepherdjerred.thestorm.discord.adapter.paper;

import com.shepherdjerred.thestorm.core.players.HostPresence;
import com.shepherdjerred.thestorm.discord.app.HostPresenceConfig;
import java.util.function.Consumer;
import org.bukkit.Server;
import org.slf4j.Logger;

/**
 * Resolves the host's signed Mojang skin texture off the main thread using Paper's async profile
 * completion so the virtual tab-list entry displays their real skin head.
 */
public final class HostProfileResolver {

  private HostProfileResolver() {}

  public static void fetchAsync(
      Server server,
      HostPresenceConfig config,
      Consumer<HostPresence.SkinTexture> onResolved,
      Logger logger) {
    var name = config.playerName();
    var _ =
        server
            .createProfile(config.hostUuid(), name)
            .update()
            .whenComplete((profile, failure) -> {
              if (failure != null) {
                logger.warn("Could not fetch Mojang skin profile for host {}", name, failure);
                return;
              }
              for (var property : profile.getProperties()) {
                var signature = property.getSignature();
                if ("textures".equals(property.getName())
                    && signature != null
                    && !property.getValue().isBlank()
                    && !signature.isBlank()) {
                  onResolved.accept(new HostPresence.SkinTexture(property.getValue(), signature));
                  return;
                }
              }
            });
  }
}
