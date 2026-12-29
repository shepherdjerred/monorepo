package com.shepherdjerred.thestorm.towns.adapter.archive;

import com.shepherdjerred.thestorm.core.config.StrictYaml;
import com.shepherdjerred.thestorm.towns.domain.land.BlockPos;
import com.shepherdjerred.thestorm.towns.domain.lock.Lock;
import com.shepherdjerred.thestorm.towns.domain.lock.LockGrant;
import com.shepherdjerred.thestorm.towns.domain.lock.LockSharing;
import com.shepherdjerred.thestorm.towns.domain.parcel.PlotRecovery;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/** Native shop definitions and lock permissions accompany the schematic. */
public final class AuxiliaryArchive {
  private static final JsonMapper JSON = JsonMapper.builder().build();

  public static final class Contents {
    private final int version;
    private final byte[] shops;
    private final List<Lock> locks;

    @com.fasterxml.jackson.annotation.JsonCreator
    public Contents(
        @com.fasterxml.jackson.annotation.JsonProperty("version") int version,
        @com.fasterxml.jackson.annotation.JsonProperty("shops") byte[] shops,
        @com.fasterxml.jackson.annotation.JsonProperty("locks") List<Lock> locks) {
      if (version != 3) {
        throw new IllegalArgumentException("unknown plot auxiliary archive version");
      }
      this.version = version;
      this.shops = shops.clone();
      this.locks = List.copyOf(locks);
    }

    @com.fasterxml.jackson.annotation.JsonProperty("shops")
    public byte[] shops() {
      return shops.clone();
    }

    @com.fasterxml.jackson.annotation.JsonProperty("version")
    public int version() {
      return version;
    }

    @com.fasterxml.jackson.annotation.JsonProperty("locks")
    public List<Lock> locks() {
      return locks;
    }
  }

  private AuxiliaryArchive() {}

  /** Explicit version-one migration preserves the former single-owner lock wire format. */
  public record LegacyLock(
      UUID id,
      UUID owner,
      Set<BlockPos> blocks,
      Map<UUID, LockGrant> trusted,
      Lock.Options options) {
    Lock migrate() {
      return new Lock(
          id, owner, blocks, trusted, options, Lock.Restoration.NONE, LockSharing.DEFAULT);
    }
  }

  public static final class LegacyContents {
    private final int version;
    private final byte[] shops;
    private final List<LegacyLock> locks;

    @com.fasterxml.jackson.annotation.JsonCreator
    public LegacyContents(
        @com.fasterxml.jackson.annotation.JsonProperty("version") int version,
        @com.fasterxml.jackson.annotation.JsonProperty("shops") byte[] shops,
        @com.fasterxml.jackson.annotation.JsonProperty("locks") List<LegacyLock> locks) {
      if (version != 1) throw new IllegalArgumentException("not a version-one plot archive");
      this.version = version;
      this.shops = shops.clone();
      this.locks = List.copyOf(locks);
    }

    @com.fasterxml.jackson.annotation.JsonProperty("version")
    public int version() {
      return version;
    }

    @com.fasterxml.jackson.annotation.JsonProperty("shops")
    public byte[] shops() {
      return shops.clone();
    }

    @com.fasterxml.jackson.annotation.JsonProperty("locks")
    public List<LegacyLock> locks() {
      return locks;
    }
  }

  public static byte[] encode(Contents contents) {
    return JSON.writeValueAsBytes(contents);
  }

  public static Contents decode(byte[] bytes) {
    return decode(bytes, JSON.readTree(bytes));
  }

  /**
   * V28 pinned old town shares in the live lock table. Capture the same evidence in unfinished
   * journals before a reset or rollback can delete it. An absent lock has no provable town.
   */
  public static Optional<byte[]> migrateLocks(
      byte[] bytes, UUID owner, PlotRecovery.State state, Map<UUID, Lock> live) {
    var wire = JSON.readTree(bytes);
    if (version(wire) == 3) return Optional.empty();
    var legacy = decode(bytes, wire);
    var locks = legacy.locks().stream().map(lock -> pin(lock, owner, state, live)).toList();
    return Optional.of(encode(new Contents(3, legacy.shops(), locks)));
  }

  private static Lock pin(Lock saved, UUID owner, PlotRecovery.State state, Map<UUID, Lock> live) {
    if (!saved.owner().equals(owner) || !saved.options().sharedWithTown()) return saved;
    var current = live.get(saved.id());
    if (current == null) return saved;
    var pinned =
        saved.withSharing(LockSharing.DEFAULT.town(current.sharing().groups().town(), false));
    // Placement and rollback compare translated blocks against the destination independently.
    var expected =
        switch (state) {
          case SNAPSHOT -> pinned;
          case PLACING, ROLLING_BACK -> pinned.relocated(current.blocks());
          default -> throw new IllegalArgumentException("not a pending world change: " + state);
        };
    return expected.equals(current) ? pinned : saved;
  }

  private static int version(JsonNode wire) {
    var version = wire.get("version");
    if (version == null || !version.isIntegralNumber() || !version.canConvertToInt()) {
      throw new IllegalStateException("plot auxiliary archive has no integer version");
    }
    return version.intValue();
  }

  private static Contents decode(byte[] bytes, JsonNode wire) {
    var version = version(wire);
    if (version == 1) {
      var legacy =
          StrictYaml.parseJson(
                  "version-one plot auxiliary",
                  new String(bytes, java.nio.charset.StandardCharsets.UTF_8),
                  LegacyContents.class)
              .fold(
                  contents -> contents,
                  problems -> {
                    throw new IllegalStateException(
                        "invalid version-one plot archive: " + problems);
                  });
      return new Contents(
          3, legacy.shops(), legacy.locks().stream().map(LegacyLock::migrate).toList());
    }
    if (version == 2
        && wire instanceof tools.jackson.databind.node.ObjectNode root
        && root.get("locks") instanceof tools.jackson.databind.node.ArrayNode locks) {
      // Version two had restoration metadata but no pinned audiences, shape or deadlines.
      for (var lock : locks) {
        if (!(lock instanceof tools.jackson.databind.node.ObjectNode entry)
            || entry.has("sharing")) {
          throw new IllegalStateException("invalid version-two lock");
        }
        entry.set("sharing", JSON.valueToTree(LockSharing.DEFAULT));
      }
      root.put("version", 3);
      bytes = JSON.writeValueAsBytes(root);
    }
    return StrictYaml.parseJson(
            "plot auxiliary",
            new String(bytes, java.nio.charset.StandardCharsets.UTF_8),
            Contents.class)
        .fold(
            contents -> contents,
            problems -> {
              throw new IllegalStateException("invalid plot auxiliary archive: " + problems);
            });
  }
}
