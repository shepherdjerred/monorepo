package com.shepherdjerred.thestorm.npcs.adapter.paper;

import org.bukkit.NamespacedKey;
import org.bukkit.plugin.Plugin;

/**
 * The persistent-data keys that mark our entities.
 *
 * @param npc {@code thestorm:npc}, the NPC id on a Mannequin
 * @param fingerprint the definition fingerprint the Mannequin was last set up from
 * @param skin the skin the Mannequin wears, so the profile is only touched when it changes
 * @param home the last applied home, so a reload can relocate a saved Mannequin
 * @param navigator marks a hidden navigator mob
 * @param marker marks a quest-marker text display
 * @param mount the rider's NPC id on its companion mount
 */
public record NpcKeys(
    NamespacedKey npc,
    NamespacedKey fingerprint,
    NamespacedKey skin,
    NamespacedKey home,
    NamespacedKey navigator,
    NamespacedKey marker,
    NamespacedKey mount) {

  public static NpcKeys of(Plugin plugin) {
    return new NpcKeys(
        new NamespacedKey(plugin, "npc"),
        new NamespacedKey(plugin, "npc_fingerprint"),
        new NamespacedKey(plugin, "npc_skin"),
        new NamespacedKey(plugin, "npc_home"),
        new NamespacedKey(plugin, "npc_navigator"),
        new NamespacedKey(plugin, "npc_marker"),
        new NamespacedKey(plugin, "npc_mount"));
  }
}
