package com.shepherdjerred.thestorm.landmarks.domain.step;

/**
 * A mob of an event.
 *
 * @param entity its Bukkit entity type
 * @param wears the block on its head, or {@code AIR}
 */
public record MobSpec(String entity, String wears, Body body, Trait trait) {}
