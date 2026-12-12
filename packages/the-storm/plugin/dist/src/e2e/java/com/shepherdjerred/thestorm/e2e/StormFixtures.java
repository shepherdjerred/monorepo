package com.shepherdjerred.thestorm.e2e;

import java.io.File;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import org.bukkit.Material;
import org.bukkit.World;
import org.bukkit.WorldCreator;
import org.bukkit.WorldType;
import org.bukkit.block.BlockFace;
import org.bukkit.block.data.Bisected;
import org.bukkit.block.data.type.Bed;
import org.bukkit.configuration.ConfigurationSection;
import org.bukkit.configuration.file.YamlConfiguration;
import org.bukkit.event.EventHandler;
import org.bukkit.event.Listener;
import org.bukkit.event.server.PluginDisableEvent;
import org.bukkit.plugin.java.JavaPlugin;

/**
 * Builds only disposable synthetic fixtures from the shipped coordinates, for the modules the
 * staged config.yml switches on. The full suite enables everything; the e2e suite enables a few
 * modules and needs only their fixtures (and must not move the main world's spawn into the air).
 */
public final class StormFixtures extends JavaPlugin implements Listener {
  private static final int WANDER_FLOOR_RADIUS = 7;

  /** A flat world with no terrain at all: the rwf maps bring their own. */
  private static final String VOID_PRESET =
      "{\"layers\":[{\"block\":\"minecraft:air\",\"height\":1}],\"biome\":\"minecraft:the_void\"}";

  private File content;
  private World world;
  private com.shepherdjerred.thestorm.e2e.maps.MapExportFixtures mapExporter;
  private com.shepherdjerred.thestorm.e2e.maps.MapConnectionFixtures mapConnections;
  private com.shepherdjerred.thestorm.e2e.maps.NavigationFixtures navigation;
  private com.shepherdjerred.thestorm.e2e.maps.PursuitFixtures pursuit;
  private com.shepherdjerred.thestorm.e2e.maps.TraversalFixtures traversal;
  private com.shepherdjerred.thestorm.e2e.maps.HealthFixtures health;
  private com.shepherdjerred.thestorm.e2e.maps.AuthoredCombatFixtures authoredCombat;
  private com.shepherdjerred.thestorm.e2e.maps.CloseStartFixtures closeStarts;
  private com.shepherdjerred.thestorm.e2e.maps.DetailsExportFixtures detailsExporter;
  private JfrFixtures jfr;
  private final FixtureShutdown shutdown = new FixtureShutdown(this::closeJfr, this::closeFixtures);

  @Override
  public void onEnable() {
    if (!"FALSE".equalsIgnoreCase(System.getenv("ONLINE_MODE"))) {
      throw new IllegalStateException("Synthetic fixtures require an offline test server");
    }
    content = new File(getDataFolder().getParentFile(), "TheStorm");
    com.shepherdjerred.thestorm.arena.adapter.paper.ArenaFixtures.install(this, content.toPath());
    RepeaterFixtures.install(this);
    HeritageFixtures.install(this);
    SkytravelFixtures.install(this);
    new BeginnerFixtures(this).register();
    world = Objects.requireNonNull(getServer().getWorld("world"));
    prepareHistoricalShops();
    var modules = section(yaml("config.yml"), "modules");
    var prepared = new ArrayList<String>();
    var worldOn = enabled(modules, "world", prepared);
    var townsOn = enabled(modules, "towns", prepared);
    if (worldOn || townsOn) {
      // world.yml lists these worlds and towns.yml claims in them. The skylands
      // module generates skylands itself, so it is stood in only while that module is off.
      survivalWorlds(!switchedOn(modules, "skylands"), !switchedOn(modules, "creative"));
    }
    if (worldOn) {
      merchantStands();
    }
    if (townsOn) {
      var generatedWorlds =
          switchedOn(modules, "skylands")
              ? Set.of(
                  com.shepherdjerred.thestorm.core.config.ConfigFiles.load(
                          content.toPath().resolve("skylands.json"),
                          com.shepherdjerred.thestorm.skylands.domain.SkylandsConfig.class)
                      .world())
              : Set.<String>of();
      protectedWorlds(generatedWorlds);
      HistoricalLockFixtures.seed(world, content.toPath());
      prepareHistoricalTowns();
    }
    if (enabled(modules, "essentials", prepared)) {
      HistoricalHomeFixtures.seed(content.toPath());
      world.setSpawnLocation(0, 65, 0);
      var essentials = yaml("essentials.yml");
      stand(section(essentials, "spawn"));
      stand(section(essentials, "newcomerSpawn"));
    }
    if (enabled(modules, "npcs", prepared)) {
      npcFixtures();
    }
    if (enabled(modules, "arena", prepared)) {
      arenaFixtures();
      prepareSettlement();
    }
    if (enabled(modules, "shards", prepared)) {
      shardFixtures();
    }
    if (enabled(modules, "seasonal", prepared)) {
      seasonalFixtures();
    }
    if (enabled(modules, "rwf", prepared)) {
      rwfWorld();
    }
    if (enabled(modules, "creative", prepared)) {
      creativeWorld();
    }
    getLogger().info("Prepared synthetic fixtures for Storm modules " + prepared);
    new PlotFixtures(this).register();
    new DuelFixtures(this).register();
    new InferenceLoadFixtures(this).register();
    new RegressionFixtures(this).register();
    new CapacityCombatFixtures(this).register();
    new com.shepherdjerred.thestorm.e2e.maps.CapacityBehaviorFixtures(this).register();
    new BotTransferFixtures(this).register();
    mapExporter = new com.shepherdjerred.thestorm.e2e.maps.MapExportFixtures(this, world);
    mapExporter.register();
    mapConnections = new com.shepherdjerred.thestorm.e2e.maps.MapConnectionFixtures(this);
    mapConnections.register();
    navigation = new com.shepherdjerred.thestorm.e2e.maps.NavigationFixtures(this, world);
    navigation.register();
    pursuit = new com.shepherdjerred.thestorm.e2e.maps.PursuitFixtures(this, world);
    pursuit.register();
    traversal = new com.shepherdjerred.thestorm.e2e.maps.TraversalFixtures(this, world);
    traversal.register();
    health = new com.shepherdjerred.thestorm.e2e.maps.HealthFixtures(this);
    health.register();
    authoredCombat = new com.shepherdjerred.thestorm.e2e.maps.AuthoredCombatFixtures(this);
    authoredCombat.register();
    closeStarts = new com.shepherdjerred.thestorm.e2e.maps.CloseStartFixtures(this);
    closeStarts.register();
    detailsExporter = new com.shepherdjerred.thestorm.e2e.maps.DetailsExportFixtures(this, world);
    detailsExporter.register();
    new com.shepherdjerred.thestorm.e2e.maps.MapLifecycleFixtures(this).register();
    jfr = new JfrFixtures(this);
    jfr.register();
    getServer().getPluginManager().registerEvents(this, this);
  }

  private void prepareHistoricalShops() {
    var mode = System.getenv("STORM_E2E_HISTORICAL_SHOPS");
    if (mode != null) HistoricalShopFixtures.prepare(world, content.toPath(), mode);
  }

  private void prepareHistoricalTowns() {
    if ("1".equals(System.getenv("STORM_E2E_HISTORICAL_TOWNS"))) {
      HistoricalTownFixtures.seed(content.toPath());
    }
  }

  /** The fixtures start first, so release shared plugin resources before TheStorm unloads. */
  @EventHandler
  public void onPluginDisable(PluginDisableEvent event) {
    shutdown.pluginDisabling(event.getPlugin().getName());
  }

  @Override
  public void onDisable() {
    shutdown.close();
  }

  private void closeFixtures() {
    if (mapExporter != null) mapExporter.close();
    if (mapConnections != null) mapConnections.close();
    if (navigation != null) navigation.close();
    if (pursuit != null) pursuit.close();
    if (traversal != null) traversal.close();
    if (health != null) health.close();
    if (authoredCombat != null) authoredCombat.close();
    if (closeStarts != null) closeStarts.close();
    if (detailsExporter != null) detailsExporter.close();
    getLogger().info("Released synthetic fixture resources");
  }

  private void closeJfr() {
    if (jfr != null) jfr.close();
  }

  /** Whether {@code module} is switched on; a config that omits it is a staging bug. */
  private static boolean enabled(ConfigurationSection modules, String module, List<String> on) {
    if (switchedOn(modules, module)) {
      on.add(module);
      return true;
    }
    return false;
  }

  private static boolean switchedOn(ConfigurationSection modules, String module) {
    if (!modules.isBoolean(module)) {
      throw new IllegalStateException("config.yml does not list module " + module);
    }
    return modules.getBoolean(module);
  }

  private static void survivalWorlds(boolean skylands, boolean creative) {
    var names = new ArrayList<>(List.of("frontier", "map2"));
    if (skylands) {
      names.add("skylands");
    }
    if (creative) {
      names.add("creative");
    }
    for (var name : names) {
      Objects.requireNonNull(
          new WorldCreator(name).type(WorldType.FLAT).generateStructures(false).createWorld());
    }
  }

  private void merchantStands() {
    for (var anchor : yaml("world.yml").getMapList("merchant.anchors")) {
      stand(
          ((Number) anchor.get("x")).doubleValue(),
          ((Number) anchor.get("y")).doubleValue(),
          ((Number) anchor.get("z")).doubleValue());
    }
  }

  private void npcFixtures() {
    var files = new File(content, "npcs").list((folder, file) -> file.endsWith(".yml"));
    if (files == null || files.length == 0) {
      throw new IllegalStateException("Missing fixture source " + new File(content, "npcs"));
    }
    var contentFiles = Arrays.stream(files).sorted().map(name -> yaml("npcs/" + name)).toList();
    var homes =
        contentFiles.stream()
            .map(contentFile -> section(contentFile, "npcs"))
            .flatMap(npcs -> npcs.getKeys(false).stream().map(id -> section(npcs, id)))
            .toList();
    // Build the broad wander floors before cutting clearance for individual stations.
    for (var npc : homes) {
      if (!mount(npc).startsWith("boat:")) {
        var home = section(npc, "home");
        floor(home.getDouble("x"), home.getDouble("y"), home.getDouble("z"), WANDER_FLOOR_RADIUS);
      }
    }
    var beds = new HashSet<String>();
    contentFiles.forEach(contentFile -> collectNpcBeds(contentFile, beds));
    contentFiles.forEach(contentFile -> prepareNpcStations(contentFile, beds));
    homes.forEach(this::prepareNpcHome);
  }

  private static void collectNpcBeds(YamlConfiguration contentFile, Set<String> beds) {
    var schedules = section(contentFile, "schedules");
    for (var id : schedules.getKeys(false)) {
      for (var slot : section(schedules, id).getMapList("slots")) {
        if (slot.get("activity") instanceof String activity && activity.startsWith("sleep ")) {
          beds.add(activity.substring("sleep ".length()));
        }
      }
    }
  }

  private void prepareNpcStations(YamlConfiguration contentFile, Set<String> beds) {
    var places = section(contentFile, "places");
    for (var id : places.getKeys(false)) {
      var point = section(places, id);
      npcFooting(point);
      if (beds.contains(id)) {
        bed(point);
      }
    }
  }

  private void prepareNpcHome(ConfigurationSection npc) {
    var home = section(npc, "home");
    var mount = mount(npc);
    if (mount.startsWith("boat:")) {
      mountBerth(home, true);
      return;
    }
    if (mount.startsWith("horse:")) {
      mountBerth(home, false);
    }
    npcFooting(home);
  }

  private static String mount(ConfigurationSection npc) {
    return Objects.requireNonNull(npc.getString("mount"), "NPC fixture mount");
  }

  private void npcFooting(ConfigurationSection point) {
    stand(point);
    var exactY = point.getDouble("y");
    var y = (int) Math.floor(exactY);
    var fraction = exactY - y;
    var x = (int) Math.floor(point.getDouble("x"));
    var z = (int) Math.floor(point.getDouble("z"));
    if (fraction == 0.5) {
      block(x, y, z, Material.STONE_SLAB);
    } else if (fraction == 0.9375) {
      block(x, y, z, Material.DIRT_PATH);
    }
  }

  private void mountBerth(ConfigurationSection point, boolean boat) {
    var x = (int) Math.floor(point.getDouble("x"));
    var y = (int) Math.floor(point.getDouble("y"));
    var z = (int) Math.floor(point.getDouble("z"));
    for (var dx = -1; dx <= 1; dx++) {
      for (var dz = -1; dz <= 1; dz++) {
        block(x + dx, y, z + dz, boat ? Material.WATER : Material.AIR);
        for (var dy = 1; dy <= 3; dy++) {
          block(x + dx, y + dy, z + dz, Material.AIR);
        }
      }
    }
  }

  private void bed(ConfigurationSection point) {
    var x = (int) Math.floor(point.getDouble("x"));
    var y = (int) Math.floor(point.getDouble("y"));
    var z = (int) Math.floor(point.getDouble("z"));
    block(x, y - 1, z + 1, Material.STONE);
    for (var part : Bed.Part.values()) {
      var bed = (Bed) Material.WHITE_BED.createBlockData();
      bed.setFacing(BlockFace.SOUTH);
      bed.setPart(part);
      world.getBlockAt(x, y, z + (part == Bed.Part.HEAD ? 1 : 0)).setBlockData(bed, false);
    }
  }

  private void arenaFixtures() {
    var arena = yaml("arena/arenas/colosseum.yml");
    var min = section(arena, "region.min");
    var max = section(arena, "region.max");
    for (var x = min.getInt("x") >> 4; x <= max.getInt("x") >> 4; x++) {
      for (var z = min.getInt("z") >> 4; z <= max.getInt("z") >> 4; z++) {
        world.getChunkAt(x, z).setForceLoaded(true);
      }
    }
    colosseumFloor(min, max);
    for (var name : List.of("lobby", "spectator", "exit")) {
      stand(section(arena, name));
    }
    for (var name : List.of("playerSpawns", "mobSpawns")) {
      for (var point : arena.getMapList(name)) {
        stand(
            ((Number) point.get("x")).doubleValue(),
            ((Number) point.get("y")).doubleValue(),
            ((Number) point.get("z")).doubleValue());
      }
    }
    for (var point : arena.getMapList("lootChests")) {
      var x = ((Number) point.get("x")).intValue();
      var y = ((Number) point.get("y")).intValue();
      var z = ((Number) point.get("z")).intValue();
      chestPlatform(x, y, z);
      stand(
          ((Number) point.get("x")).doubleValue() + .5,
          ((Number) point.get("y")).doubleValue() + 1,
          ((Number) point.get("z")).doubleValue() + .5);
      block(
          ((Number) point.get("x")).intValue(),
          ((Number) point.get("y")).intValue(),
          ((Number) point.get("z")).intValue(),
          Material.CHEST);
    }
    var signs = section(arena, "classSigns");
    for (var id : signs.getKeys(false)) {
      var point = section(signs, id);
      block(point.getInt("x"), point.getInt("y"), point.getInt("z"), Material.OAK_WALL_SIGN);
    }
    var ready = section(arena, "readyBlock");
    block(ready.getInt("x"), ready.getInt("y"), ready.getInt("z"), Material.IRON_BLOCK);
  }

  private void colosseumFloor(ConfigurationSection min, ConfigurationSection max) {
    // The disposable flat world is far below the saved arena's floor.
    for (var x = min.getInt("x"); x <= max.getInt("x"); x++) {
      for (var z = min.getInt("z"); z <= max.getInt("z"); z++) {
        block(x, 40, z, Material.STONE);
      }
    }
  }

  private void chestPlatform(int x, int y, int z) {
    // Give the interacting player a platform beside the raised chest.
    for (var dx = -1; dx <= 1; dx++) {
      for (var dz = -1; dz <= 1; dz++) {
        block(x + dx, y, z + dz, Material.STONE);
      }
    }
  }

  private void prepareSettlement() {
    var survival =
        com.shepherdjerred.thestorm.core.config.ConfigFiles.load(
            content.toPath().resolve("arena/survival.yml"),
            com.shepherdjerred.thestorm.arena.domain.survival.SurvivalContent.class);
    prepareSurvival(survival);
    var rustworks =
        com.shepherdjerred.thestorm.core.config.ConfigFiles.load(
                content.toPath().resolve("arena/rustworks.yml"),
                com.shepherdjerred.thestorm.arena.domain.survival.SurvivalMapContent.class)
            .withRules(survival);
    prepareSurvival(rustworks);
  }

  private void prepareSurvival(
      com.shepherdjerred.thestorm.arena.domain.survival.SurvivalContent survival) {
    var arenaWorld = voidWorld(survival.arena().world());
    arenaWorld.setSpawnLocation(
        (int) Math.floor(survival.arena().lobby().x()),
        (int) survival.arena().lobby().y(),
        (int) Math.floor(survival.arena().lobby().z()));
    arenaWorld.setDifficulty(org.bukkit.Difficulty.NORMAL);
    com.shepherdjerred.thestorm.arena.domain.survival.SurvivalBlueprint.blocks(survival)
        .forEach((pos, material) -> {
          arenaWorld.getChunkAt(pos.x() >> 4, pos.z() >> 4).setForceLoaded(true);
          arenaWorld
              .getBlockAt(pos.x(), pos.y(), pos.z())
              .setBlockData(
                  material.startsWith("minecraft:")
                      ? org.bukkit.Bukkit.createBlockData(material)
                      : Material.valueOf(material).createBlockData(),
                  false);
        });
  }

  /** Region protection needs its named worlds even when the arena module is disabled. */
  private void protectedWorlds(Set<String> generatedWorlds) {
    var towns =
        com.shepherdjerred.thestorm.core.config.ConfigFiles.load(
            content.toPath().resolve("towns.yml"),
            com.shepherdjerred.thestorm.towns.domain.TownsConfig.class);
    var modules = section(yaml("config.yml"), "modules");
    towns.claims().worlds().stream()
        .filter(name ->
            !(name.equals("skylands") && switchedOn(modules, "skylands"))
                && !(name.equals("creative") && switchedOn(modules, "creative")))
        .filter(name -> getServer().getWorld(name) == null)
        .forEach(this::voidWorld);
    towns.regions().stream()
        .flatMap(region -> region.areas().all().stream())
        .map(com.shepherdjerred.thestorm.towns.domain.region.Area::world)
        .distinct()
        .filter(name -> !generatedWorlds.contains(name))
        .filter(name -> getServer().getWorld(name) == null)
        .forEach(this::voidWorld);
    var parcels =
        com.shepherdjerred.thestorm.core.config.ConfigFiles.load(
            content.toPath().resolve("parcels.yml"),
            com.shepherdjerred.thestorm.towns.domain.parcel.ParcelsConfig.class);
    parcels.parcels().stream()
        .map(parcel -> parcel.area().world())
        .distinct()
        .filter(name -> getServer().getWorld(name) == null)
        .forEach(this::voidWorld);
  }

  private World voidWorld(String name) {
    return Objects.requireNonNull(
        new WorldCreator(name)
            .type(WorldType.FLAT)
            .generatorSettings(VOID_PRESET)
            .generateStructures(false)
            .createWorld());
  }

  private void shardFixtures() {
    for (var altar : yaml("shards.yml").getMapList("altars")) {
      block(
          ((Number) altar.get("x")).intValue(),
          ((Number) altar.get("y")).intValue(),
          ((Number) altar.get("z")).intValue(),
          Material.valueOf((String) altar.get("material")));
    }
  }

  private void seasonalFixtures() {
    for (var event : yaml("seasonal.yml").getMapList("events")) {
      for (var activity : (List<?>) event.get("activities")) {
        // Bukkit exposes nested YAML lists as maps; reload each activity as a section.
        var config = new YamlConfiguration();
        ((Map<?, ?>) activity).forEach((key, value) -> config.set(key.toString(), value));
        if ("doors".equals(config.getString("type"))) {
          config.getMapList("doors").forEach(this::seasonalDoor);
        }
      }
    }
  }

  /** Both halves of one authored door, standing on stone, at its offset from (0,65,0). */
  private void seasonalDoor(Map<?, ?> door) {
    var x = ((Number) door.get("east")).intValue();
    var y = 65 + ((Number) door.get("up")).intValue();
    var z = ((Number) door.get("south")).intValue();
    var material = Material.valueOf((String) door.get("material"));
    block(x, y - 1, z, Material.STONE);
    for (var half : Bisected.Half.values()) {
      var data = (org.bukkit.block.data.type.Door) material.createBlockData();
      data.setHalf(half);
      world.getBlockAt(x, y + (half == Bisected.Half.TOP ? 1 : 0), z).setBlockData(data, false);
    }
  }

  /**
   * The creative plot world, loaded with this plugin's generator before the creative module seals
   * it. Paper asks TheStorm for the generator while this plugin is still starting.
   */
  private void creativeWorld() {
    var storm =
        (JavaPlugin) Objects.requireNonNull(getServer().getPluginManager().getPlugin("TheStorm"));
    // Paper's string resolver rejects a plugin before enable; the fixture runs before Storm.
    var generator = Objects.requireNonNull(storm.getDefaultWorldGenerator("creative", "creative"));
    Objects.requireNonNull(
        new WorldCreator("creative").generator(generator).generateStructures(false).createWorld());
  }

  /**
   * The two worlds rwf.yml names, as an operator would provision them through Multiverse: flat and
   * empty, loaded before TheStorm enables so the module can seal them and paste the lobby and maps.
   */
  private void rwfWorld() {
    var worlds = section(yaml("rwf.yml"), "worlds");
    // The restored map world is a prerequisite. RWF itself must provision its absent lobby.
    var name = Objects.requireNonNull(worlds.getString("maps"), "rwf.yml worlds.maps");
    Objects.requireNonNull(
        new WorldCreator(name)
            .type(WorldType.FLAT)
            .generatorSettings(VOID_PRESET)
            .generateStructures(false)
            .createWorld());
    getLogger()
        .info(
            "RWF fixture lobby loaded before module: "
                + (getServer().getWorld(Objects.requireNonNull(worlds.getString("lobby")))
                    != null));
  }

  private YamlConfiguration yaml(String path) {
    var file = new File(content, path);
    if (!file.isFile()) {
      throw new IllegalStateException("Missing fixture source " + file);
    }
    return YamlConfiguration.loadConfiguration(file);
  }

  private static ConfigurationSection section(ConfigurationSection parent, String key) {
    return Objects.requireNonNull(parent.getConfigurationSection(key), key);
  }

  private void floor(double x, double y, double z, int radius) {
    var bx = (int) Math.floor(x);
    var below = (int) Math.floor(y) - 1;
    var bz = (int) Math.floor(z);
    for (var dx = -radius; dx <= radius; dx++) {
      for (var dz = -radius; dz <= radius; dz++) {
        world.getChunkAt((bx + dx) >> 4, (bz + dz) >> 4).setForceLoaded(true);
        var ground = world.getBlockAt(bx + dx, below, bz + dz);
        if (ground.getType().isAir()) {
          ground.setType(Material.STONE, false);
        }
      }
    }
  }

  private void stand(ConfigurationSection point) {
    stand(point.getDouble("x"), point.getDouble("y"), point.getDouble("z"));
  }

  private void stand(double x, double y, double z) {
    var bx = (int) Math.floor(x);
    var by = (int) Math.floor(y);
    var bz = (int) Math.floor(z);
    block(bx, by - 1, bz, Material.STONE);
    block(bx, by, bz, Material.AIR);
    block(bx, by + 1, bz, Material.AIR);
  }

  private void block(int x, int y, int z, Material material) {
    world.getChunkAt(x >> 4, z >> 4).setForceLoaded(true);
    world.getBlockAt(x, y, z).setType(material, false);
  }
}
