export const GSC_RUNTIME_CORE = `glitterSplitLines(raw)
{
\tlines = [];
\tif (!isDefined(raw) || raw == "")
\t{
\t\treturn lines;
\t}

\t// Scan with getSubStr to avoid MW2 strTok's 1024-byte buffer truncation on multi-KB files.
\tlineStart = 0;
\tlineLen = 0;
\tfor (i = 0; i < raw.size; i++)
\t{
\t\tch = raw[i];
\t\tif (ch == "\\n" || ch == "\\r")
\t\t{
\t\t\tif (lineLen > 0)
\t\t\t{
\t\t\t\tlines[lines.size] = getSubStr(raw, lineStart, lineStart + lineLen);
\t\t\t}
\t\t\tif (ch == "\\r" && i < raw.size - 1 && raw[i + 1] == "\\n")
\t\t\t{
\t\t\t\ti++;
\t\t\t}
\t\t\tlineLen = 0;
\t\t\tlineStart = i + 1;
\t\t\tcontinue;
\t\t}
\t\tlineLen++;
\t}
\tif (lineLen > 0)
\t{
\t\tlines[lines.size] = getSubStr(raw, lineStart, lineStart + lineLen);
\t}
\treturn lines;
}

glitterLoadPersonaPhrases(id)
{
\tphrases = [];
\tpath = "scriptdata/glitter_chat/" + id + ".txt";
\tif (!fileexists(path))
\t{
\t\tprintconsole("GlitterBot: missing phrase file " + path + "\\n");
\t\treturn phrases;
\t}

\traw = fileread(path);
\tif (!isDefined(raw) || raw == "")
\t{
\t\treturn phrases;
\t}

\tlines = glitterSplitLines(raw);
\tfor (i = 0; i < lines.size; i++)
\t{
\t\tline = lines[i];
\t\tparts = strTok(line, "|");
\t\tif (parts.size < 2)
\t\t{
\t\t\tcontinue;
\t\t}
\t\tcat = parts[0];
\t\tmsg = parts[1];
\t\tfor (j = 2; j < parts.size; j++)
\t\t{
\t\t\tmsg = msg + "|" + parts[j];
\t\t}
\t\tif (!isDefined(phrases[cat]))
\t\t{
\t\t\tphrases[cat] = [];
\t\t}
\t\tphrases[cat][phrases[cat].size] = msg;
\t}
\treturn phrases;
}

glitterLoadPairBanter()
{
\tpath = "scriptdata/glitter_chat/pairs.txt";
\tif (!fileexists(path))
\t{
\t\treturn;
\t}

\traw = fileread(path);
\tif (!isDefined(raw) || raw == "")
\t{
\t\treturn;
\t}

\tlines = glitterSplitLines(raw);
\tfor (i = 0; i < lines.size; i++)
\t{
\t\tline = lines[i];
\t\tparts = strTok(line, "|");
\t\tif (parts.size < 4)
\t\t{
\t\t\tcontinue;
\t\t}
\t\tkey = tolower(parts[0]) + "|" + tolower(parts[1]) + "|" + tolower(parts[2]);
\t\tmsg = parts[3];
\t\tfor (j = 4; j < parts.size; j++)
\t\t{
\t\t\tmsg = msg + "|" + parts[j];
\t\t}
\t\tif (!isDefined(level.glitterPairs[key]))
\t\t{
\t\t\tlevel.glitterPairs[key] = [];
\t\t}
\t\tlevel.glitterPairs[key][level.glitterPairs[key].size] = msg;
\t}
}

glitterStripColors(str)
{
\tif (!isDefined(str) || str == "")
\t{
\t\treturn "";
\t}
\tout = "";
\tfor (i = 0; i < str.size; i++)
\t{
\t\tif (str[i] == "^" && i + 1 < str.size)
\t\t{
\t\t\ti++;
\t\t\tcontinue;
\t\t}
\t\tout = out + str[i];
\t}
\treturn out;
}

glitterReplaceToken(str, token, replacement)
{
\tif (!isDefined(str) || !isSubStr(str, token))
\t{
\t\treturn str;
\t}
\tresult = "";
\ttokenLen = token.size;
\ti = 0;
\twhile (i < str.size)
\t{
\t\tif (i + tokenLen <= str.size && getSubStr(str, i, i + tokenLen) == token)
\t\t{
\t\t\tresult = result + replacement;
\t\t\ti = i + tokenLen;
\t\t}
\t\telse
\t\t{
\t\t\tresult = result + getSubStr(str, i, i + 1);
\t\t\ti++;
\t\t}
\t}
\treturn result;
}

glitterFormatTokens(msg, targetName, streakVal)
{
\tout = msg;
\tif (isDefined(targetName) && targetName != "")
\t{
\t\tout = glitterReplaceToken(out, "{target}", glitterStripColors(targetName));
\t}
\tif (isDefined(streakVal))
\t{
\t\tout = glitterReplaceToken(out, "{streak}", "" + streakVal);
\t}
\treturn out;
}

glitterOnBotConnected()
{
\tfor (;;)
\t{
\t\tlevel waittill("bot_connected", bot);
\t\tif (isDefined(bot))
\t\t{
\t\t\tbot thread glitterInitBot();
\t\t}
\t}
}

glitterInitBot()
{
\tself endon("disconnect");

\tif (!isDefined(self.name))
\t{
\t\treturn;
\t}

\tnameKey = tolower(glitterStripColors(self.name));
\tif (!isDefined(level.glitterPersonas[nameKey]))
\t{
\t\treturn;
\t}

\tpersona = level.glitterPersonas[nameKey];
\tself.glitterPersona = persona;
\tself.glitterPersonaId = persona.id;

\telapsed = 0.0;
\twhile (elapsed < 5.0)
\t{
\t\tif (isDefined(self.pers) && isDefined(self.pers["bots"]) && isDefined(self.pers["bots"]["behavior"]) && isDefined(self.pers["bots"]["skill"]))
\t\t{
\t\t\tbreak;
\t\t}
\t\twait 0.05;
\t\telapsed = elapsed + 0.05;
\t}

\t// Let Bot Warfare finish its own difficulty initialization before applying overrides.
\twait 0.25;

\tif (isDefined(self.pers) && isDefined(self.pers["bots"]) && isDefined(self.pers["bots"]["behavior"]))
\t{
\t\tself.pers["bots"]["behavior"]["camp"] = persona.camp;
\t\tself.pers["bots"]["behavior"]["follow"] = persona.follow;
\t\tself.pers["bots"]["behavior"]["sprint"] = persona.sprint;
\t\tself.pers["bots"]["behavior"]["jump"] = persona.jump;
\t\tself.pers["bots"]["behavior"]["strafe"] = persona.strafe;
\t\tself.pers["bots"]["behavior"]["crouch"] = persona.crouch;
\t\tself.pers["bots"]["behavior"]["nade"] = persona.nade;
\t\tself.pers["bots"]["behavior"]["switch"] = persona.switchWeapon;
\t\tself.pers["bots"]["behavior"]["quickscope"] = persona.quickscope;
\t}
\tif (isDefined(self.pers) && isDefined(self.pers["bots"]) && isDefined(self.pers["bots"]["skill"]))
\t{
\t\tself.pers["bots"]["skill"]["base"] = persona.skillBase;
\t}

\tprintconsole("GlitterBot: applied persona " + persona.id + " to " + self.name + "\\n");

\tself.glitterDeathStreak = 0;
\tself.glitterKillStreak = 0;
\tself.glitterLastEndedStreak = 0;
\tself.glitterLastDeathTime = 0;
\tself.glitterLastKiller = undefined;
\tself.glitterLastKillTime = 0;
\tself.glitterRapidKills = 0;
\tself.glitterLastChatTime = 0;
\tself.glitterUsedIndices = [];
\tself.glitterUsedCount = [];

\tself thread glitterWatchSpawnLoadout();
\tself thread glitterWatchKills();
\tself thread glitterWatchDeaths();
\tself thread glitterWatchBotEvents();
\tself thread glitterAmbientLoop();
}

glitterWatchSpawnLoadout()
{
\tself endon("disconnect");
\tlevel endon("game_ended");

\tpersona = self.glitterPersona;
\tif (!isDefined(persona) || !persona.hasLoadout)
\t{
\t\treturn;
\t}

\tfor (;;)
\t{
\t\tself waittill("spawned_player");

\t\tif (getDvarInt("glitter_custom_loadouts") == 0)
\t\t{
\t\t\tcontinue;
\t\t}
\t\tif (tolower(getDvar("g_gametype")) == "gun")
\t\t{
\t\t\tcontinue;
\t\t}

\t\twait 0.15;

\t\tif (!isAlive(self))
\t\t{
\t\t\tcontinue;
\t\t}
\t\tif (randomInt(100) >= 65)
\t\t{
\t\t\tcontinue;
\t\t}
\t\tif (persona.primaries.size == 0)
\t\t{
\t\t\tcontinue;
\t\t}

\t\tprimary = persona.primaries[randomInt(persona.primaries.size)];
\t\tself takeAllWeapons();
\t\tself giveWeapon(primary);
\t\tself giveMaxAmmo(primary);

\t\tif (persona.secondaries.size > 0)
\t\t{
\t\t\tsecondary = persona.secondaries[randomInt(persona.secondaries.size)];
\t\t\tself giveWeapon(secondary);
\t\t\tself giveMaxAmmo(secondary);
\t\t}
\t\tif (persona.offhands.size > 0)
\t\t{
\t\t\toffhand = persona.offhands[randomInt(persona.offhands.size)];
\t\t\tself giveWeapon(offhand);
\t\t\tself giveMaxAmmo(offhand);
\t\t}

\t\tself switchToWeapon(primary);
\t}
}`;
