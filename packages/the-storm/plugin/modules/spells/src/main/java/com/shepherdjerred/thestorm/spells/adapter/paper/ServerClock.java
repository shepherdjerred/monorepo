package com.shepherdjerred.thestorm.spells.adapter.paper;

import java.time.InstantSource;
import org.bukkit.Server;

/**
 * The server and the module's clock, which the ticking spell parts (projectiles, following lights)
 * need together: the server to find players and entities, the clock for timers.
 */
public record ServerClock(Server server, InstantSource time) {}
