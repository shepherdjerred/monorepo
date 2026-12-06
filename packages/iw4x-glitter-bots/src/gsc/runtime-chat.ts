export const GSC_RUNTIME_CHAT = `glitterCanSay(chance, bypassCooldown)
{
\tchatMod = getDvarFloat("glitter_chat_rate");
\tif (chatMod <= 0.0)
\t{
\t\treturn false;
\t}

\tnow = getTime();
\tif (!bypassCooldown)
\t{
\t\tif (isDefined(self.glitterLastChatTime) && (now - self.glitterLastChatTime) < level.glitterBotCooldownMs)
\t\t{
\t\t\treturn false;
\t\t}
\t\tif ((now - level.glitterLastGlobalChat) < level.glitterGlobalCooldownMs)
\t\t{
\t\t\treturn false;
\t\t}
\t}

\teffectiveChance = chance * chatMod;
\tif (chance < 100 && randomInt(100) >= effectiveChance)
\t{
\t\treturn false;
\t}

\treturn true;
}

glitterCommitSay(msg, allowBuddy)
{
\tif (!isDefined(msg) || msg == "")
\t{
\t\treturn false;
\t}

\tnow = getTime();
\tself.glitterLastChatTime = now;
\tlevel.glitterLastGlobalChat = now;
\tself sayall(msg);

\tif (allowBuddy)
\t{
\t\tlevel thread glitterMaybeBuddyReply(self);
\t}
\treturn true;
}

glitterSayCategory(cat, chance, bypassCooldown, allowBuddy, targetName, streakVal)
{
\tif (!isDefined(self.glitterPersonaId))
\t{
\t\treturn false;
\t}
\tif (!self glitterCanSay(chance, bypassCooldown))
\t{
\t\treturn false;
\t}

\tpath = "scriptdata/glitter_chat/" + self.glitterPersonaId + "__" + cat + ".txt";
\tline = self glitterPickLineFromFile(path);
\tif (line == "")
\t{
\t\treturn false;
\t}

\tline = glitterFormatTokens(line, targetName, streakVal);
\treturn self glitterCommitSay(line, allowBuddy);
}

glitterSayPair(targetId, ev, chance, targetName, streakVal)
{
\tif (!isDefined(self.glitterPersonaId) || !isDefined(targetId) || targetId == "")
\t{
\t\treturn false;
\t}

\tpath = "scriptdata/glitter_chat/pair__" + self.glitterPersonaId + "__" + targetId + "__" + ev + ".txt";
\tif (!fileexists(path))
\t{
\t\treturn false;
\t}
\tif (!self glitterCanSay(chance, false))
\t{
\t\treturn false;
\t}

\tline = self glitterPickLineFromFile(path);
\tif (line == "")
\t{
\t\treturn false;
\t}

\tline = glitterFormatTokens(line, targetName, streakVal);
\treturn self glitterCommitSay(line, true);
}

glitterMaybeBuddyReply(speaker)
{
\tlevel endon("game_ended");

\tif (!isDefined(speaker) || randomInt(100) >= 20)
\t{
\t\treturn;
\t}

\tspeakerName = "";
\tif (isDefined(speaker.name))
\t{
\t\tspeakerName = glitterStripColors(speaker.name);
\t}

\twait 2.0 + (randomInt(21) * 0.1);

\tbuddies = [];
\tfor (i = 0; i < level.players.size; i++)
\t{
\t\tp = level.players[i];
\t\tif (isDefined(p) && p != speaker && isDefined(p.glitterPersona))
\t\t{
\t\t\tbuddies[buddies.size] = p;
\t\t}
\t}

\tif (buddies.size == 0)
\t{
\t\treturn;
\t}

\tbuddy = buddies[randomInt(buddies.size)];
\tbuddy glitterSayCategory("reply_buddy", 100, false, false, speakerName, 0);
}

glitterIsExplosiveWeapon(weap)
{
\tif (!isDefined(weap) || weap == "" || weap == "none")
\t{
\t\treturn false;
\t}
\tcls = weaponClass(weap);
\tif (cls == "grenade" || cls == "rocketlauncher")
\t{
\t\treturn true;
\t}
\tlw = tolower(weap);
\tif (isSubStr(lw, "frag") || isSubStr(lw, "semtex") || isSubStr(lw, "c4") || isSubStr(lw, "claymore") || isSubStr(lw, "rpg") || isSubStr(lw, "at4") || isSubStr(lw, "javelin") || isSubStr(lw, "m79") || isSubStr(lw, "stinger") || isSubStr(lw, "gl_"))
\t{
\t\treturn true;
\t}
\treturn false;
}

glitterIsMeleeWeapon(weap)
{
\tif (!isDefined(weap) || weap == "" || weap == "none")
\t{
\t\treturn false;
\t}
\tlw = tolower(weap);
\tif (isSubStr(lw, "riotshield") || isSubStr(lw, "knife"))
\t{
\t\treturn true;
\t}
\treturn false;
}

glitterIsSniperWeapon(weap)
{
\tif (!isDefined(weap) || weap == "" || weap == "none")
\t{
\t\treturn false;
\t}
\tif (weaponClass(weap) == "sniper")
\t{
\t\treturn true;
\t}
\tlw = tolower(weap);
\tif (isSubStr(lw, "cheytac") || isSubStr(lw, "barrett") || isSubStr(lw, "wa2000") || isSubStr(lw, "m21"))
\t{
\t\treturn true;
\t}
\treturn false;
}

glitterIsShotgunWeapon(weap)
{
\tif (!isDefined(weap) || weap == "" || weap == "none")
\t{
\t\treturn false;
\t}
\tif (weaponClass(weap) == "spread")
\t{
\t\treturn true;
\t}
\tlw = tolower(weap);
\tif (isSubStr(lw, "spas12") || isSubStr(lw, "aa12") || isSubStr(lw, "striker") || isSubStr(lw, "ranger") || isSubStr(lw, "m1014") || isSubStr(lw, "model1887"))
\t{
\t\treturn true;
\t}
\treturn false;
}

glitterDetectKillWeaponCategory(weap, mod)
{
\tif (isDefined(mod))
\t{
\t\tif (mod == "MOD_MELEE")
\t\t{
\t\t\treturn "kill_melee";
\t\t}
\t\tif (mod == "MOD_HEAD_SHOT")
\t\t{
\t\t\treturn "kill_headshot";
\t\t}
\t\tif (mod == "MOD_EXPLOSIVE" || mod == "MOD_GRENADE" || mod == "MOD_GRENADE_SPLASH" || mod == "MOD_PROJECTILE" || mod == "MOD_PROJECTILE_SPLASH")
\t\t{
\t\t\treturn "kill_explosive";
\t\t}
\t}

\tif (glitterIsMeleeWeapon(weap))
\t{
\t\treturn "kill_melee";
\t}
\tif (glitterIsSniperWeapon(weap))
\t{
\t\treturn "kill_sniper";
\t}
\tif (glitterIsShotgunWeapon(weap))
\t{
\t\treturn "kill_shotgun";
\t}
\tif (glitterIsExplosiveWeapon(weap))
\t{
\t\treturn "kill_explosive";
\t}
\treturn "kill_generic";
}

glitterDetectDeathWeaponCategory(attacker, mod)
{
\tif (isDefined(mod))
\t{
\t\tif (mod == "MOD_MELEE")
\t\t{
\t\t\treturn "death_melee";
\t\t}
\t\tif (mod == "MOD_EXPLOSIVE" || mod == "MOD_GRENADE" || mod == "MOD_GRENADE_SPLASH" || mod == "MOD_PROJECTILE" || mod == "MOD_PROJECTILE_SPLASH")
\t\t{
\t\t\treturn "death_explosive";
\t\t}
\t}

\tif (isDefined(attacker) && isPlayer(attacker))
\t{
\t\tweap = attacker getCurrentWeapon();
\t\tif (glitterIsMeleeWeapon(weap))
\t\t{
\t\t\treturn "death_melee";
\t\t}
\t\tif (glitterIsSniperWeapon(weap))
\t\t{
\t\t\treturn "death_sniper";
\t\t}
\t\tif (glitterIsExplosiveWeapon(weap))
\t\t{
\t\t\treturn "death_explosive";
\t\t}
\t}
\treturn "death_generic";
}`;
