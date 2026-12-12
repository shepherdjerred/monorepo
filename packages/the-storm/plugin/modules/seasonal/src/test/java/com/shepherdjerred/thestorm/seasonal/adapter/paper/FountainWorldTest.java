package com.shepherdjerred.thestorm.seasonal.adapter.paper;

import static java.util.Objects.requireNonNull;
import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.seasonal.domain.FountainLayout;
import com.shepherdjerred.thestorm.seasonal.domain.FountainLayout.Point;
import com.shepherdjerred.thestorm.seasonal.domain.FountainProtocol.State;
import java.util.Collection;
import java.util.List;
import java.util.function.Predicate;
import org.bukkit.Material;
import org.bukkit.NamespacedKey;
import org.bukkit.block.BlockState;
import org.bukkit.entity.Entity;
import org.bukkit.persistence.PersistentDataType;
import org.bukkit.plugin.PluginDescriptionFile;
import org.bukkit.util.BoundingBox;
import org.jspecify.annotations.Nullable;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.MockBukkit;
import org.mockbukkit.mockbukkit.ServerMock;
import org.mockbukkit.mockbukkit.world.ChunkMock;
import org.mockbukkit.mockbukkit.world.WorldMock;

final class FountainWorldTest {

  private static final int Y = 64;
  private static final NamespacedKey KEY = new NamespacedKey("thestorm", "winter_vigil_fountain");
  private static final FountainLayout LAYOUT =
      new FountainLayout(
          "world",
          new Point(15, Y, 0),
          new Point(17, Y, 0),
          List.of("minecraft:air", "minecraft:water", "minecraft:stone", "minecraft:lantern"),
          List.of(1, 0, 1),
          List.of(3, 2, 2));

  private ServerMock server;
  private SeasonalTestPlugin plugin;
  private SiteWorld world;

  @BeforeEach
  void start() {
    server = MockBukkit.mock();
    plugin =
        MockBukkit.loadWith(
            SeasonalTestPlugin.class,
            new PluginDescriptionFile("TheStorm", "test", SeasonalTestPlugin.class.getName()));
    world = new SiteWorld();
    world.setName("world");
    server.addWorld(world);
    world.getBlockAt(15, Y, 0).setType(Material.WATER, false);
    world.getBlockAt(16, Y, 0).setType(Material.AIR, false);
    world.getBlockAt(17, Y, 0).setType(Material.WATER, false);
  }

  @AfterEach
  void stop() {
    MockBukkit.unmock();
  }

  @Test
  void swapsInPlaceAndRestoresTheExactOriginalStatesAcrossChunks() {
    assertThat(site().apply(false)).isEqualTo(State.UNCHANGED);
    assertThat(site().apply(true)).isEqualTo(State.PLACED);
    assertThat(types()).containsExactly(Material.LANTERN, Material.STONE, Material.STONE);
    assertThat(site().apply(true)).isEqualTo(State.UNCHANGED);
    assertThat(site().apply(false)).isEqualTo(State.RESTORED);
    assertOriginal();
    assertThat(site().apply(false)).isEqualTo(State.UNCHANGED);
  }

  @Test
  void defersWhileThePrismIsOccupied() {
    world.occupant = server.addPlayer();
    assertThat(site().apply(true)).isEqualTo(State.DEFERRED);
    assertOriginal();
  }

  @Test
  void refusesToChangeAnyChunkAfterASiteEditOrUnexpectedBlockEntity() {
    world.getBlockAt(17, Y, 0).setType(Material.AIR, false);
    assertThat(site().apply(true)).isEqualTo(State.DRIFT);
    assertThat(types()).containsExactly(Material.WATER, Material.AIR, Material.AIR);

    world.getBlockAt(17, Y, 0).setType(Material.WATER, false);
    world.right.tiles = new BlockState[] {world.getBlockAt(17, Y, 0).getState()};
    assertThat(site().apply(true)).isEqualTo(State.DRIFT);
    assertOriginal();
  }

  @Test
  void resumesAnInterruptedCrossChunkPlacementAndRestoresAfterRestart() {
    assertThat(site().apply(true)).isEqualTo(State.PLACED);
    // Simulate chunks saved at two different points of a write.
    world.getBlockAt(15, Y, 0).setType(Material.WATER, false);
    world.left.getPersistentDataContainer().remove(KEY);
    var right = world.right.getPersistentDataContainer();
    var marker = requireNonNull(right.get(KEY, PersistentDataType.STRING));
    right.set(KEY, PersistentDataType.STRING, marker.replace("lantern:", "changing:"));
    world.getBlockAt(17, Y, 0).setType(Material.WATER, false);
    assertThat(site().apply(true)).isEqualTo(State.PLACED);
    assertThat(site().apply(false)).isEqualTo(State.RESTORED);
    assertOriginal();
  }

  @Test
  void appliesNoWritesWhenTheFreshlyLoadedLanternWasEdited() {
    assertThat(site().apply(true)).isEqualTo(State.PLACED);
    // The changed cell equals the other reviewed snapshot, but no transition owned the edit.
    world.getBlockAt(17, Y, 0).setType(Material.WATER, false);
    assertThat(site().apply(false)).isEqualTo(State.DRIFT);
    assertThat(types()).containsExactly(Material.LANTERN, Material.STONE, Material.WATER);
  }

  private FountainWorld site() {
    return new FountainWorld(plugin, world, LAYOUT);
  }

  private List<Material> types() {
    return List.of(
        world.getBlockAt(15, Y, 0).getType(),
        world.getBlockAt(16, Y, 0).getType(),
        world.getBlockAt(17, Y, 0).getType());
  }

  private void assertOriginal() {
    assertThat(types()).containsExactly(Material.WATER, Material.AIR, Material.WATER);
    assertThat(world.left.getPersistentDataContainer().has(KEY)).isFalse();
    assertThat(world.right.getPersistentDataContainer().has(KEY)).isFalse();
  }

  private static final class SiteWorld extends WorldMock {
    private final SiteChunk left = new SiteChunk(this, 0);
    private final SiteChunk right = new SiteChunk(this, 1);
    private @Nullable Entity occupant;

    @Override
    public ChunkMock getChunkAt(int x, int z) {
      if (z == 0 && x == 0) {
        return left;
      }
      if (z == 0 && x == 1) {
        return right;
      }
      return super.getChunkAt(x, z);
    }

    @Override
    public boolean isChunkLoaded(int x, int z) {
      return (z == 0 && (x == 0 || x == 1)) || super.isChunkLoaded(x, z);
    }

    @Override
    public Collection<Entity> getNearbyEntities(
        BoundingBox box, @Nullable Predicate<? super Entity> filter) {
      var entity = occupant;
      return entity != null && (filter == null || filter.test(entity))
          ? List.of(entity)
          : List.of();
    }
  }

  private static final class SiteChunk extends ChunkMock {
    private BlockState[] tiles = new BlockState[0];

    SiteChunk(WorldMock world, int x) {
      super(world, x, 0);
    }

    @Override
    public BlockState[] getTileEntities(boolean useSnapshot) {
      return tiles.clone();
    }
  }
}
