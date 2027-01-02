package com.shepherdjerred.thestorm.skylands.app;

/**
 * Published once the skylands world is created or loaded with its generator, before any later
 * module enables. A module that cannot work without the world {@code find}s this; it is absent when
 * the world failed to load and stays closed.
 *
 * @param name the loaded world's name
 */
public record SkylandsWorld(String name) {}
