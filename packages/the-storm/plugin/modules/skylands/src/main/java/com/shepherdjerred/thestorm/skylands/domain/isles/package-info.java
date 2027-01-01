/**
 * The {@code isles-v1} world: thirty biomes on floating lands, their structures and the road that
 * joins them. Where everything stands is read from a plan that the planner wrote ahead of time;
 * this package only turns that plan and the world seed into blocks. It holds no Paper types, and
 * everything here is immutable once built, so any number of threads may generate chunks at once.
 */
@NullMarked
package com.shepherdjerred.thestorm.skylands.domain.isles;

import org.jspecify.annotations.NullMarked;
