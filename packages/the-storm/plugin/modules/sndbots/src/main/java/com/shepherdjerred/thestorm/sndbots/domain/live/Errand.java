package com.shepherdjerred.thestorm.sndbots.domain.live;

import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;

/**
 * Where an automaton is being sent, by whatever way there is.
 *
 * @param end where it is to end up
 */
public record Errand(Vec3 end) {}
