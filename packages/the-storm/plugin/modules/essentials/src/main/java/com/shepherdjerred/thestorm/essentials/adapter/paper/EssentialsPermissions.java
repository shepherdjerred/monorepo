package com.shepherdjerred.thestorm.essentials.adapter.paper;

import java.util.ArrayList;
import java.util.List;
import org.bukkit.permissions.Permission;
import org.bukkit.permissions.PermissionDefault;
import org.bukkit.plugin.PluginManager;

/**
 * Essentials' permissions. Player commands default to everyone and staff commands to operators;
 * LuckPerms can override either way.
 */
public final class EssentialsPermissions {

  static final String PREFIX = "thestorm.essentials.";
  static final String SPAWN = PREFIX + "spawn";
  static final String HOME = PREFIX + "home";
  static final String TPA = PREFIX + "tpa";
  static final String BACK = PREFIX + "back";
  static final String WARP = PREFIX + "warp";
  static final String SET_WARP = PREFIX + "setwarp";
  static final String DEL_WARP = PREFIX + "delwarp";
  static final String RULES = PREFIX + "rules";
  static final String DOCS = PREFIX + "docs";
  static final String GUIDE = PREFIX + "guide";
  static final String KIT = PREFIX + "kit";
  static final String AFK = PREFIX + "afk";
  static final String PING = PREFIX + "ping";
  static final String PING_OTHERS = PREFIX + "ping.others";
  static final String PLAYTIME = PREFIX + "playtime";
  static final String PLAYTIME_OTHERS = PREFIX + "playtime.others";
  static final String GETPOS = PREFIX + "getpos";
  static final String GETPOS_OTHERS = PREFIX + "getpos.others";
  static final String COMPASS = PREFIX + "compass";
  static final String DEPTH = PREFIX + "depth";
  static final String TRASH = PREFIX + "trash";
  static final String KICK = PREFIX + "kick";
  static final String BAN = PREFIX + "ban";
  static final String KICK_EXEMPT = PREFIX + "kick.exempt";
  static final String BAN_EXEMPT = PREFIX + "ban.exempt";
  static final String HISTORY = PREFIX + "history";
  static final String WARN = PREFIX + "warn";
  static final String TELEPORT_FREE = PREFIX + "teleport.free";
  static final String TELEPORT_NO_COOLDOWN = PREFIX + "teleport.nocooldown";

  private final PluginManager plugins;
  private final List<Permission> registered = new ArrayList<>();

  public EssentialsPermissions(PluginManager plugins) {
    this.plugins = plugins;
  }

  /** Registers existing player commands and OP-only warp creation and moderation. */
  public void register() {
    add(SPAWN, "Use /spawn", PermissionDefault.TRUE);
    add(HOME, "Use /home, /sethome, /delhome and /homes", PermissionDefault.TRUE);
    add(
        TPA,
        "Use /tpa, /tpahere, /tpaccept, /tpdeny, /tpacancel and /tptoggle",
        PermissionDefault.TRUE);
    add(BACK, "Use /back", PermissionDefault.TRUE);
    add(WARP, "Use /warp", PermissionDefault.TRUE);
    add(RULES, "Use /rules", PermissionDefault.TRUE);
    add(DOCS, "Use /docs and receive field guides", PermissionDefault.TRUE);
    add(GUIDE, "Use /guide", PermissionDefault.TRUE);
    add(KIT, "Use /kit to read about the starter and minigame kits", PermissionDefault.TRUE);
    add(AFK, "Use /afk", PermissionDefault.TRUE);
    add(PING, "Check your own /ping", PermissionDefault.TRUE);
    add(PING_OTHERS, "Check another player's /ping", PermissionDefault.OP);
    add(PLAYTIME, "Check your own /playtime", PermissionDefault.TRUE);
    add(PLAYTIME_OTHERS, "Check another player's /playtime", PermissionDefault.OP);
    add(GETPOS, "Check your own /getpos and /coords", PermissionDefault.TRUE);
    add(GETPOS_OTHERS, "Check another player's /getpos and /coords", PermissionDefault.OP);
    add(COMPASS, "Use /compass", PermissionDefault.TRUE);
    add(DEPTH, "Use /depth", PermissionDefault.TRUE);
    add(TRASH, "Use /trash and /disposal", PermissionDefault.TRUE);
    add(SET_WARP, "Use /setwarp", PermissionDefault.OP);
    add(DEL_WARP, "Use /delwarp", PermissionDefault.OP);
    add(KICK, "Use /kick", PermissionDefault.OP);
    add(BAN, "Use /ban, /tempban, /unban, /pardon and /banlist", PermissionDefault.OP);
    add(HISTORY, "Use /history", PermissionDefault.OP);
    add(WARN, "Use /warn on online or offline players", PermissionDefault.OP);
    add(KICK_EXEMPT, "Cannot be kicked", PermissionDefault.OP);
    add(BAN_EXEMPT, "Cannot be banned", PermissionDefault.OP);
    add(TELEPORT_FREE, "Teleport without paying", PermissionDefault.OP);
    add(TELEPORT_NO_COOLDOWN, "Teleport without cooldowns", PermissionDefault.OP);
  }

  /** Removes everything {@link #register} added. */
  public void unregister() {
    registered.forEach(plugins::removePermission);
    registered.clear();
  }

  private void add(String name, String description, PermissionDefault byDefault) {
    var permission = new Permission(name, description, byDefault);
    plugins.addPermission(permission);
    registered.add(permission);
  }
}
