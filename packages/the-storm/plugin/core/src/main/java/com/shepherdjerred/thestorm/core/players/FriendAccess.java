package com.shepherdjerred.thestorm.core.players;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.HexFormat;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.stream.Collectors;

/** What the other player can do on this owner's property with and without a friendship. */
@FunctionalInterface
public interface FriendAccess {
  FriendAccess DISABLED = (owner, other) -> Optional.of(new Impact(List.of()));

  /** Main thread. Empty while the provider cannot give an authoritative answer. */
  Optional<Impact> project(UUID owner, UUID other);

  enum Area {
    HOME,
    CAMP,
    TOWN,
    LOCK
  }

  enum Capability {
    BUILD,
    BREAK,
    USE_STORAGE,
    USE_CONTROLS,
    PLACE_AND_RECOVER,
    OPEN_LOCK
  }

  /** A non-friend right persists after removal. PROTECTED means no grant in either state. */
  enum Basis {
    FRIEND,
    MEMBER,
    NATION,
    OUTSIDE_BUILDERS,
    INVITATION,
    GROUP,
    PUBLIC,
    PROTECTED
  }

  /** Scope identifies a settlement or a single lock. A home or shared chunk uses chunk units. */
  record Scope(Area area, UUID id, String label) {}

  record Position(String world, int x, int y, int z) {}

  record Effect(Scope scope, Position position, Capability capability, Basis basis) {
    private String canonical() {
      var world = position.world();
      return scope.area()
          + "|"
          + scope.id()
          + "|"
          + world.length()
          + ":"
          + world
          + "|"
          + position.x()
          + "|"
          + position.y()
          + "|"
          + position.z()
          + "|"
          + capability
          + "|"
          + basis;
    }
  }

  record Impact(List<Effect> effects) {
    public Impact {
      effects =
          effects.stream()
              .distinct()
              .sorted(java.util.Comparator.comparing(Effect::canonical))
              .toList();
    }

    /** Includes every scoped right, so replacing a claim cannot hide behind unchanged counts. */
    public String fingerprint(boolean autoTeleport) {
      var canonical =
          effects.stream()
              .map(Effect::canonical)
              .collect(Collectors.joining("\n", "v1:" + autoTeleport + "\n", ""));
      try {
        var digest = MessageDigest.getInstance("SHA-256");
        return HexFormat.of().formatHex(digest.digest(canonical.getBytes(StandardCharsets.UTF_8)));
      } catch (NoSuchAlgorithmException unavailable) {
        throw new IllegalStateException(unavailable);
      }
    }
  }
}
