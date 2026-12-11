package com.shepherdjerred.thestorm.spells.domain.temporary;

import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.TreeMap;

/**
 * Temporary leaves (Yggdrasil's canopy). Leaves are the one non-inert block a spell may place:
 * placed {@code persistent=true} they never decay, but the server still rewrites their {@code
 * distance} as neighbours change, and a bucket or dispenser can waterlog them. {@link #settle} lets
 * the revert recognise its own leaves through those changes, so they always come down; every other
 * temporary block must still be found exactly as placed.
 */
public final class Foliage {

  /** Leaf properties the world may change on a placed leaf without making it someone else's. */
  private static final Set<String> SHIFTING = Set.of("distance", "waterlogged");

  private static final String PERSISTENT = "persistent";

  private Foliage() {}

  /** True when {@code data} (a block data string) is a leaf block placed never to decay. */
  public static boolean persistentLeaves(String data) {
    return parse(data)
        .filter(leaf -> leaf.name().endsWith("_leaves"))
        .map(leaf -> "true".equals(leaf.properties().get(PERSISTENT)))
        .orElse(false);
  }

  /**
   * The block data the revert should compare against {@code placed}: {@code placed} itself when
   * {@code current} is the same persistent leaf with only its distance or water changed, otherwise
   * {@code current} unchanged.
   */
  public static String settle(String placed, String current) {
    if (!persistentLeaves(placed) || !persistentLeaves(current)) {
      return current;
    }
    var want = parse(placed).orElseThrow();
    var have = parse(current).orElseThrow();
    return want.name().equals(have.name()) && fixed(want).equals(fixed(have)) ? placed : current;
  }

  private static Map<String, String> fixed(Leaf leaf) {
    var fixed = new TreeMap<>(leaf.properties());
    fixed.keySet().removeAll(SHIFTING);
    return fixed;
  }

  /** A block data string split into its block name and properties. */
  private record Leaf(String name, Map<String, String> properties) {}

  private static Optional<Leaf> parse(String data) {
    var open = data.indexOf('[');
    if (open < 0) {
      return Optional.of(new Leaf(data, Map.of()));
    }
    if (!data.endsWith("]")) {
      return Optional.empty();
    }
    var properties = new TreeMap<String, String>();
    var body = data.substring(open + 1, data.length() - 1);
    if (!body.isEmpty()) {
      for (var pair : body.split(",", -1)) {
        var equals = pair.indexOf('=');
        if (equals <= 0) {
          return Optional.empty();
        }
        properties.put(pair.substring(0, equals), pair.substring(equals + 1));
      }
    }
    return Optional.of(new Leaf(data.substring(0, open), properties));
  }
}
