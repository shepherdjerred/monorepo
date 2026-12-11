package com.shepherdjerred.thestorm.spells.domain.temporary;

import java.util.Set;

/**
 * The non-solid blocks a spell may place as temporary blocks. Solid temporary blocks never share a
 * block with a creature; these may (a cobweb at a creature's feet, a light at its caster's head),
 * so they are an allowlist of blocks that cannot suffocate, hold items or change by themselves:
 * {@code LIGHT} (invisible light), {@code COBWEB} (slows) and {@code POWDER_SNOW} (sinks and
 * freezes). Every other temporary block must be a solid, inert block.
 */
public final class PassableBlocks {

  private static final Set<String> ALLOWED = Set.of("LIGHT", "COBWEB", "POWDER_SNOW");

  private PassableBlocks() {}

  /** True when {@code name} (an upper-case material name) may be placed as a passable block. */
  public static boolean allows(String name) {
    return ALLOWED.contains(name);
  }

  /** The allowlist, for error messages. */
  public static Set<String> allowed() {
    return ALLOWED;
  }
}
