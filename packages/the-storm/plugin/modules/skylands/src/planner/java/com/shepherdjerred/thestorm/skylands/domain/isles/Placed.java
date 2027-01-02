package com.shepherdjerred.thestorm.skylands.domain.isles;

/** An authored piece, by name, at a place. */
record Placed(String piece, Spot at, int turn) {}
