export const GSC_RUNTIME_CHAT = `glitterPickFromBag(bagKey, lines)
{
\tif (!isDefined(lines) || lines.size == 0)
\t{
\t\treturn "";
\t}
\tif (!isDefined(self.glitterUsedIndices))
\t{
\t\tself.glitterUsedIndices = [];
\t}
\tif (!isDefined(self.glitterUsedCount))
\t{
\t\tself.glitterUsedCount = [];
\t}
\tif (!isDefined(self.glitterUsedIndices[bagKey]) || !isDefined(self.glitterUsedCount[bagKey]) || self.glitterUsedCount[bagKey] >= lines.size)
\t{
\t\tself.glitterUsedIndices[bagKey] = [];
\t\tself.glitterUsedCount[bagKey] = 0;
\t}

\tavailable = [];
\tfor (i = 0; i < lines.size; i++)
\t{
\t\tif (!isDefined(self.glitterUsedIndices[bagKey][i]))
\t\t{
\t\t\tavailable[available.size] = i;
\t\t}
\t}

\tif (available.size == 0)
\t{
\t\tself.glitterUsedIndices[bagKey] = [];
\t\tself.glitterUsedCount[bagKey] = 0;
\t\tchosenIdx = randomInt(lines.size);
\t}
\telse
\t{
\t\tchosenIdx = available[randomInt(available.size)];
\t}

\tself.glitterUsedIndices[bagKey][chosenIdx] = true;
\tself.glitterUsedCount[bagKey] = self.glitterUsedCount[bagKey] + 1;
\treturn lines[chosenIdx];
}

glitterPickLine(cat)
{
\tif (!isDefined(self.glitterPersona))
\t{
\t\treturn "";
\t}
\tphrases = self.glitterPersona.phrases;
\tif (!isDefined(phrases) || !isDefined(phrases[cat]))
\t{
\t\treturn "";
\t}
\treturn self glitterPickFromBag("cat_" + cat, phrases[cat]);
}

glitterPickPairLine(targetId, ev)
{
\tif (!isDefined(self.glitterPersonaId) || !isDefined(targetId) || targetId == "")
\t{
\t\treturn "";
\t}
\tkey = self.glitterPersonaId + "|" + targetId + "|" + ev;
\tif (!isDefined(level.glitterPairs[key]))
\t{
\t\treturn "";
\t}
\treturn self glitterPickFromBag("pair_" + key, level.glitterPairs[key]);
}

glitterTrySay(msg, chance, bypassCooldown, allowBuddy)
{
\tif (!isDefined(msg) || msg == "")
\t{
\t\treturn false;
\t}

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

\tself.glitterLastChatTime = now;
\tlevel.glitterLastGlobalChat = now;
\tself sayall(msg);

\tif (allowBuddy)
\t{
\t\tlevel thread glitterMaybeBuddyReply(self);
\t}
\treturn true;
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
\tline = buddy glitterPickLine("reply_buddy");
\tif (line == "")
\t{
\t\treturn;
\t}
\tline = glitterFormatTokens(line, speakerName, 0);
\tbuddy glitterTrySay(line, 100, false, false);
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
