package com.shepherdjerred.thestorm.sndbots.domain.map;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.sndbots.domain.world.Hop;
import java.nio.ByteBuffer;
import java.security.MessageDigest;
import java.util.EnumMap;
import java.util.HexFormat;
import java.util.Map;
import java.util.Random;
import java.util.SplittableRandom;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;

/**
 * The graph baked from 3,500 random worlds, byte for byte. The digests were taken before the
 * movement rules were shared with the live search, so a change to either shows here. A deliberate
 * change to how bots move takes new digests and a new {@link TraversalCosts#MODEL_VERSION}.
 */
final class NavGraphGoldenTest {
  private static final int WORLDS = 200;
  private static final int TALL_WORLDS = 250;

  @ParameterizedTest
  @CsvSource({
    "CLUTTER, cff2e24ba729fb2271233d0907e5a15749f1c389f2eee5ebbd709c463d7a645a",
    "HILLS, 2d06e80680898cbf09f4e384c5043ad22694587605d0a30f6fb7d163118a57e6",
    "PLATFORMS, 71ccbc689c2bde6efffa5d8495c00c5e7a466cf870abb088e41e2bca9a096c8d",
    "FLOODED, 6ba05f3a95ff6ca0b93945f6412a3b40cfb915af4c63249b4807b08aee5ed9fc",
    "SHAFTS, e38d90043f21d22a9881746cc3c4165413c8867e5de4bb58b5fc0ed1a448dbf3",
  })
  void theBakedGraphIsUnchanged(RandomWorlds.Style style, String expected) throws Exception {
    var digest = MessageDigest.getInstance("SHA-256");
    var hops = new EnumMap<Hop, Integer>(Hop.class);
    for (var seed = 0; seed < WORLDS; seed++) {
      var random = new SplittableRandom(seed);
      var world = RandomWorlds.world(style, random);
      var graph = NavGraphBuilder.build(world, RandomWorlds.sites(world, random));
      digest(graph, digest, hops);
    }
    assertThat(hops).as("kinds of step").containsKeys(Hop.WALK, Hop.JUMP, Hop.DROP, Hop.LEAP);
    assertThat(HexFormat.of().formatHex(digest.digest()))
        .as("%s %s", style, hops)
        .isEqualTo(expected);
  }

  /** Worlds tall enough for long falls into water, a tenth of 2,500 at a time. */
  @ParameterizedTest
  @CsvSource({
    "0, f05963bc91be148aebc00f7b9aa37ad6a368616b62938d6de3d5764a6220e2df",
    "1, 06b04c3b5bdf3c2b0a6a3f485074545a302ab490ad474c73c1b7e7411b683a77",
    "2, 66c8a35bff5e6001c45b0bbdf2fd7b772dc35c2bf617264c32ed690c8741af92",
    "3, d712dfe10e132026f31f4a1de4a995faa76761a698f1061fd6fa4cae1c7dc73c",
    "4, eb10ac742b5d9bd440cf6bfb459daa7bdcdbaa4d085019124099f57abf333636",
    "5, 330860ccfd220a576a2d9ebfa3ed489f711a4c2cce2f3be09da06055b04ebb5f",
    "6, 37aa71dd7e90b7804af7c22f9130d46a8a017164d6e24f9895cb53b8dc1b2a39",
    "7, 8947b71fb2a5c39404fc3fbd77637ed2cae32eab0857778f7c39d34a1022c479",
    "8, 0bbb93ea0fe835cbf0db156a087d319ab34155f75dfdf8a8a90255bb6a10cf62",
    "9, 14bf4c15ab098dc6903c7c24c29c8dc6ae6f3b256625483d3f6cab9d9ebfbe3c",
  })
  void theGraphOfTallWorldsIsUnchanged(int batch, String expected) throws Exception {
    var digest = MessageDigest.getInstance("SHA-256");
    for (var seed = 0; seed < TALL_WORLDS; seed++) {
      var world = TallWorlds.world(new Random(batch * 1000L + seed));
      digest(NavGraphBuilder.build(world), digest, new EnumMap<>(Hop.class));
    }
    assertThat(HexFormat.of().formatHex(digest.digest())).isEqualTo(expected);
  }

  private static void digest(NavGraph graph, MessageDigest digest, Map<Hop, Integer> hops) {
    var nodes = graph.nodeCount();
    for (var node = 0; node < nodes; node++) {
      put(digest, graph.cellIndex(node), graph.edgeStart(node));
      digest.update(graph.feet(node).toString().getBytes(java.nio.charset.StandardCharsets.UTF_8));
      for (var edge = graph.edgeStart(node); edge < graph.edgeEnd(node); edge++) {
        hops.merge(graph.edgeHop(edge), 1, Integer::sum);
        put(digest, graph.edgeTarget(edge), graph.edgeHop(edge).code());
        put(digest, Float.floatToRawIntBits(graph.edgeCost(edge)), graph.edgeDamage(edge));
      }
    }
    var water = graph.water();
    put(digest, water.columns());
    put(digest, water.intervals().low());
    put(digest, water.intervals().high());
    put(digest, water.intervals().start());
    put(digest, water.portals().nodes());
    put(digest, water.portals().heights());
  }

  private static void put(MessageDigest digest, int... values) {
    var bytes = ByteBuffer.allocate(values.length * Integer.BYTES);
    for (var value : values) bytes.putInt(value);
    digest.update(bytes.array());
  }
}
