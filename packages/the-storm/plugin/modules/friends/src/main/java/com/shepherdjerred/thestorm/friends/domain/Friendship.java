package com.shepherdjerred.thestorm.friends.domain;

import java.time.Instant;

/** Two players who are friends, and since when. */
public record Friendship(FriendPair pair, Instant since) {}
