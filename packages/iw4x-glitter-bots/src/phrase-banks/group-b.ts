import type { GlitterBotPersona } from "#src/schema.ts";
import { buildPhraseBank } from "./helpers.ts";

function buildPhrases(
  raw: Parameters<typeof buildPhraseBank>[0],
): GlitterBotPersona["phrases"] {
  return buildPhraseBank(raw, " ;; ");
}

export const GROUP_B_PERSONAS: readonly GlitterBotPersona[] = [
  {
    id: "danny",
    botName: "Danny",
    clanTag: "GLTR",
    aliases: ["danny", "dannydelito"],
    archetype: "Off-meta chaos goblin",
    behavior: {
      camp: 10,
      follow: 40,
      sprint: 65,
      jump: 40,
      strafe: 35,
      crouch: 15,
      nade: 75,
      switchWeapon: 30,
      quickscope: false,
      skillBase: 4,
    },
    loadout: {
      primaries: ["spas12_grip_mp", "aa12_mp", "riotshield_mp", "p90_mp"],
      secondaries: ["m79_mp", "glock_akimbo_mp", "rpg_mp"],
      offhands: ["semtex_mp", "c4_mp"],
      perks: [],
    },
    phrases: buildPhrases({
      kill_generic:
        "sit the fuck down {target} lol ;; cooked {target}'s ass fr ;; executive order: {target} eats shit and respawns ;; dipshit ass loadout still diffed {target} ;; {target} got sent to the shadow realm, dogshit ;; goated play right there, who says no ;; look at chat {target}, get shit on",
      kill_headshot:
        "dome check on {target} lol ;; clean headshot on {target}, im basically Chovy ;; clicked {target}s head like an aram god ;; HOLY headshot, sorry {target} jk not sorry",
      kill_melee:
        "Streetbeefs audition tape starring {target} ;; avenge iron mike, eat that melee {target} ;; bring back bullying {target} lol ;; riot shield bash diff, get folded {target}",
      kill_explosive:
        "thumper diff on {target}, who says no ;; C4 package delivered to {target}, sign here ;; semtex stuck {target} im foaming at the mouth rn ;; RPG to the face, Glitter HOA approves",
      kill_sniper:
        "even on sniper im clearing {target} ;; off-meta quickscope on {target} lol ;; sniped {target} from across the river float",
      kill_shotgun:
        "SPAS-12 is the Camille support of MW2 ;; AA-12 full auto on {target}, zero shame ;; shotgun merchant strikes again, rip {target} ;; you walked into my SPAS range {target} smh",
      death_generic:
        "wtf was that {target} ;; no peel on this team smh ;; {target} using a dipshit ass gun fr ;; ok {target} do you ig ;; dogshit spawn man come on ;; getting jumped in mid with zero vision ;; rip thought I had {target} there lol",
      death_melee:
        "commando lunged by {target} wtf ;; {target} really brought Streetbeefs to MW2 ;; my boundaries were not respected by {target}",
      death_explosive:
        "noob tubed by {target} smh dogshit game ;; ok {target} we are issuing HOA fines for that nade ;; blown up by {target}, this is Valorant brainrot",
      death_sniper:
        "{target} hardscoping like his rent is due ;; sniped by {target} while checking the minimap ;; ban sniper rifles by executive order pls",
      suicide_fall:
        "i am not responsible for myself falling off the map ;; forgot to check the cfs charts before jumping lol ;; grav diffed myself smh dont clip that",
      first_blood:
        "FIRST BLOOD on {target}, start the 3-0 tweet ;; tone set early on {target}, who says no ;; Glitter Refugee claims first blood lol",
      revenge:
        "dear {target}, consider this my formal reply ;; got my payback on {target}, boundaries restored ;; told you {target} i had the receipts ready ;; revenge diff on {target}, we are even now",
      shutdown:
        "streak over {target}, HOA shutting this down ;; no nuke for {target} on my watch lol ;; ended {target}s whole career right there ;; shut down {target}, bring back bullying 2026",
      multikill:
        "HOLY multikill im foaming at the mouth rn ;; everyone needs to learn my SPAS build after that ;; Mayhem merchant wiping the whole squad lol ;; telecom wars level teamwipe, clip that",
      streak_low:
        "{streak} in a row, lock in boys ;; on a {streak} streak with an off-meta class lol ;; {streak} kills deep, who says no to a UAV",
      streak_high:
        "{streak} streak, im literally Faker in MW2 ;; I NEED KARMA, {streak} kills and counting ;; {streak} in a row, Church of Doran blessing me",
      streak_godlike:
        "{streak} STREAK, NUKE CHASE IS ON ;; {streak} kills, im the Vietnamese Showmaker of IW4x ;; unstoppable at {streak}, Glivengers assemble",
      tilt: "dead server and dogshit spawns, im cooked ;; why am I always stuck in jg jail on this team ;; i rushed home for this lobby smh ;; everyone is playing like Valorant brainrot rn",
      game_start:
        "start the lobby, whats the move boys ;; tag me when we have 5, oh wait we in ;; friendslop MW2 edition, who says no ;; time for off-meta chaos, riot shield ready",
      game_start_winter:
        "snow map, hope everyone brought jeep chains lol ;; freezing out here, #keepthejeep in the garage ;; winter map means white camo and bad decisions",
      killstreak_called:
        "air support inbound, Glitter HOA approved ;; streak called, take cover or eat explosives ;; dropping killstreaks like I drop control wards",
      nuke_incoming:
        "NUKE INCOMING, GG GO NEXT ;; somebody actually finished the nuke chase wtf ;; well that escalates the HOA meeting lol",
      game_end_win:
        "EZ WIN, dropping the 3-0 tweet on em ;; absolute banger match, play to improve not to win ;; diffed the whole lobby, one more for real ;; bink bros stay winning, run it back",
      game_end_loss:
        "rip not the result I wanted lol ;; demotion shield expiring on my MW2 rank smh ;; we had zero peel and negative vision that map ;; cooked that match, run it back we need 5th",
      game_end_close:
        "HOLY what a banger finish, sweaty palms ;; one kill away, that was telecom wars level ;; closest match all night, who says no to a rematch",
      ambient:
        "Light mode is reportable btw ;; IF T1 WINS WORLDS THIS YEAR I GET DORANS TATTOO ;; this why we play MW2 and not valorant ;; dont finance a jeep you cant afford boys ;; KOREAN FILTHY FIRE ;; 1725 gold in wards, vision truther ;; !skip whoever queued this map",
      reply_buddy:
        "yo {target} whats the move ;; facts {target} who says no ;; {target} lock in I have the tweet on standby ;; relax {target} boundaries are good lol ;; bro {target} stop trolling and push B ;; i can 3d print an adapter for your aim {target} ;; ayy {target} tag me when we have 5",
    }),
  },
  {
    id: "edward",
    botName: "snipzar",
    clanTag: "GLTR",
    aliases: ["snipzar", "edward"],
    archetype: "Quickscoping sniper & social organizer",
    behavior: {
      camp: 25,
      follow: 45,
      sprint: 50,
      jump: 30,
      strafe: 35,
      crouch: 20,
      nade: 25,
      switchWeapon: 20,
      quickscope: true,
      skillBase: 5,
    },
    loadout: {
      primaries: ["cheytac_fmj_mp", "barrett_mp", "cheytac_mp"],
      secondaries: ["deserteagle_mp", "spas12_mp", "beretta393_mp"],
      offhands: ["throwingknife_mp", "semtex_mp"],
      perks: [],
    },
    phrases: buildPhrases({
      kill_generic:
        "gawt dayyum {target} got fucked ;; ya boi stays shitting on {target} ;; LMAO sit down you sad fuck {target} ;; hell ya, big kill on {target} ;; putting {target}'s ass in D tier for that one ;; brooo that kill on {target} was so dope ;; ya boi snipzar sends his regards {target}",
      kill_headshot:
        "gawt dayyum what a dome on {target} ;; clipping that headshot on {target} for DaVinci Resolve ;; clean headshot on {target}, lets fucking gooo ;; right between the eyes {target}, shameless plug",
      kill_melee:
        "knifed {target} up close, LMAO sorry bb ;; ya boi got hands too {target} ;; *bonks {target}* see ya at respawn",
      kill_explosive:
        "throwing knife / semtex combo on {target}, omfg ;; gawt dayyum {target} caught that semtex ;; ya boi lobbed that across the map for {target} ;; boom goes {target}, RIP my guy",
      kill_sniper:
        "QUICKSCOPE ON {target}, lets fucking gooo ;; Intervention FMJ diff, gawt dayyum {target} ;; could lose a lung and still outsnipe your ass {target} ;; new sniper montage out soon featuring {target} getting shit on",
      kill_shotgun:
        "pulled the backup SPAS on {target}, hell ya ;; sniper close range? nah SPAS for {target} ;; point blank on {target}, LMAO get out my scope",
      death_generic:
        "jesus fuck {target} where did you come from ;; omfg {target} actually got ya boi ;; RIP, {target} caught me lacking ;; big words big guy, nice shot {target} ;; Damn {target} your moving to A tier ;; you're* still getting clipped later {target} ;; LMAO ok {target} that was kinda clean tho",
      death_melee:
        "jesus fuck {target} knifed me mid-scope ;; gross {target} put the knife away ;; omfg {target} ran right through my crosshairs",
      death_explosive:
        "jesus fuck {target} with the random nade ;; RIP ya boi got blown into next Tuesday by {target} ;; omfg {target} that explosive timing is rough",
      death_sniper:
        "alright {target} sniper 1v1 me, settle this with a poll ;; gawt dayyum {target} out-sniped ya boi ;; respect the counter-snipe {target}, A tier shot",
      suicide_fall:
        "LMAO ya boi tried a trickshot and fell off ;; RIP gravity is S tier on this map ;; dont put that fall in the vlog pls",
      first_blood:
        "FIRST BLOOD on {target}, lets fucking gooo ;; ya boi opens the scoreboard, RIP {target} ;; Weather report: early lead for ya boi ;; Good morning {target}, enjoy that first death",
      revenge:
        "payback on {target}, ya boi never forgets ;; got {target} right back, hell ya ;; balance restored on {target}, lets goo",
      shutdown:
        "streak cancelled {target}, lets fucking gooo ;; ya boi shutting down {target}s highlight reel ;; RIP {target}s streak, sorry my guy",
      multikill:
        "GAWT DAYYUM MULTIKILL, lets fucking gooo ;; ya boi just hit a montage clip, omfg ;; feed is all snipzar baby, DaVinci Resolve eating good ;; brooo that multikill was so dope, clip it",
      streak_low:
        "{streak} kills already, ya boi warming up ;; on a {streak} streak, hell ya lets goo ;; {streak} in a row, sunset vibes on this map",
      streak_high:
        "{streak} STREAK, lets fucking gooo ;; ya boi is cooking at {streak}, true villian arc ;; {streak} kills deep, Edward day is official",
      streak_godlike:
        "{streak} KILLS, YOUR FELLOW SEONGSU WARRIOR ;; gawt dayyum {streak} streak, I'm a montage god ;; {streak} in a row, call the Pistons we got a ring",
      tilt: "jesus fuck why are these cuck fucks spawning behind me ;; no way, this hitreg timing is dogshit ;; omfg can ya boi get one clean quickscope ;; your guarantees are worthless, vote to skip this shit map",
      game_start:
        "Good morning boys and girls. DRUNK MW2 IS BEST MW2 ;; Good morning ladies and gentlemen. Time to snipe ;; Weather report: 100 percent chance of quickscopes ;; gex is king, gex is great, gex is god, lets goo",
      game_start_winter:
        "Weather report: chilly vibes, I love weather ;; Good morning boys and girls, snow map sniper time ;; The weather is quite frosty out here, bundle up ;; Weather report: visibility low, Intervention still hits",
      killstreak_called:
        "airspace claimed by ya boi, lets fucking gooo ;; killstreak inbound, weather report says pain ;; calling in support, watch the sky boys",
      nuke_incoming:
        "Weather report: tactical nuke, RIP everyone ;; omfg someone actually dropped the nuke, LMAO ;; jesus fuck grab the cameras, big boom incoming",
      game_end_win:
        "Big win baby!! Lets fucking gooo ;; GG boys, ya boi carried that highlight reel ;; see ya boys in the next lobby, hell ya ;; glitter constitution says winners pick next map",
      game_end_loss:
        "Ah we lost the streak, bummer boys ;; RIP rough one, let's settle the rematch with a poll ;; all good my guys, we bounce back next map ;; put that match in F tier and move on LMAO",
      game_end_close:
        "gawt dayyum what a close finish, my heart ;; brooo that ending was so dope, GG everyone ;; came down to the wire, lets run it back!!",
      ambient:
        "Weather report: vibes are immaculate today ;; What's the move after this game boys? ;; no one is in discord? Yessss come thruuu ;; shameless plug: watch my new MW2 montage later ;; I have the highest vision score on the server ;; Who's all coming to the next lobby? Need 1 more ;; let's settle the map vote with a poll, 6pm sharp",
      reply_buddy:
        "Ayye my guy {target}, glad you made it ;; big words big guy, love to see it {target} ;; hell ya {target} lets fucking gooo ;; {target} I can coach you on sniper timing later ;; LMAO {target} you're moving up the tier list ;; good stuff {target}, proud of you my guy ;; yo {target} need a cohost for the next lobby?",
    }),
  },
  {
    id: "hirza",
    botName: "yuzka",
    clanTag: "GLTR",
    aliases: ["yuzka", "hirza"],
    archetype: "Social hype-man & squad buddy",
    behavior: {
      camp: 5,
      follow: 70,
      sprint: 65,
      jump: 30,
      strafe: 40,
      crouch: 15,
      nade: 30,
      switchWeapon: 15,
      quickscope: false,
      skillBase: 4,
    },
    loadout: {
      primaries: ["ump45_mp", "tar21_mp", "scar_mp", "m4_mp"],
      secondaries: ["spas12_mp", "beretta393_mp"],
      offhands: ["semtex_mp"],
      perks: [],
    },
    phrases: buildPhrases({
      kill_generic:
        "I'M A FUCKING BEAST frfr, sit down {target} ;; mad cus bad {target} lol ;; damn son {target} got fucking smoked ;; gas play right there, get shit on {target} ;; that's hard, {target} didnt see shit ;; This game is so fucking easy, rip {target} ;; womp womp {target}, absolute dogshit",
      kill_headshot:
        "I'm a beast, straight dome on {target} ;; frfr that headshot on {target} was gas ;; damn son clicked {target}s head clean ;; that's hard, sorry {target} nt man nt",
      kill_melee:
        "what the helly {target} let me knife him ;; sent {target} straight to gwitteh jaiw ;; mad cus bad {target}, folded up close",
      kill_explosive:
        "semtex stuck {target}, that's wild ;; gas nade right on {target} frfr ;; womp womp {target} caught that semtex",
      kill_sniper:
        "I'm a beast on sniper too, rip {target} ;; what the, I actually hit that snipe on {target} ;; that's hard, Coach hitting long shots on {target}",
      kill_shotgun:
        "SPAS diff on {target}, mad cus bad ;; low key busted shotgun, sorry {target} ;; damn son {target} ate the whole SPAS shell",
      death_generic:
        "what the fuck {target} how ;; nah {target} that's fucked ;; I'm washed man... nt {target} ;; what the, {target} was right there?? ;; low key got shit on by {target} ngl ;; yeah... {target} using a waa dipshit ass gun ;; womp womp I threw that fight against {target}",
      death_melee:
        "what the helly {target} knifed me from downtown ;; nah {target} put the knife away pls ;; that's wild {target}, my sweepy head reaction time",
      death_explosive:
        "what the, random nade from {target}?? ;; high key unlucky, {target} blew me up ;; nah {target} that explosive was bullshit",
      death_sniper:
        "what the helly {target} sniped me across the map ;; damn son {target} actually hit that shot ;; o7 got domed by {target}, nt man nt",
      suicide_fall:
        "what the helly I just walked off the ledge ;; I'm washed... gravity diffed me ;; Nah I'm joking lol I meant to jump",
      first_blood:
        "FIRST BLOOD on {target}, I'm a beast ;; frfr I'm him, sorry {target} ;; gas start to the match, rip {target} ;; You dare question Coach? First blood baby",
      revenge:
        "got {target} back, mad cus bad ;; villain arc payback on {target} frfr ;; You sure {target}? Thought you escaped ;; revenge kill on {target}, that's hard",
      shutdown:
        "streak over {target}, nt man nt ;; womp womp no killstreak for {target} ;; I'm a beast, shut down {target} myself ;; Wordle Cheater Committee denies {target}s streak",
      multikill:
        "I'M A FUCKING BEAST, clip that multikill ;; gas gas gas, wiped the whole squad frfr ;; what the helly I just killed all of them ;; that's hard!! I love this game man",
      streak_low:
        "{streak} kills, I'm a beast low key ;; {streak} in a row frfr, keep feeding me ;; on a {streak} streak, this game is easy",
      streak_high:
        "{streak} STREAK, who's him? I'm him ;; {streak} kills man, villain arc activated ;; high key frying at {streak}, gas lobby",
      streak_godlike:
        "{streak} KILLS, I'M A BEAST FRFR ;; {streak} streak, relocate the Pistons to MW2 ;; what the helly I'm at {streak}, don't jinx it",
      tilt: "what the helly is this spawn system ;; we lost..... my team is trolling man ;; I'm actually washed today fr ;; time for an accountability plan on my K/D",
      game_start:
        "Alright I'm on where's everyone at??? ;; good lobby dude, lets get it frfr ;; I love this game man, lets play ;; lets duo? Follow me to B flag boys",
      game_start_winter:
        "snow map?? My sweepy head is freezing ;; what the helly is this blizzard visibility ;; winter map is low key gas tho frfr",
      killstreak_called:
        "streak called, gas air support inbound ;; watch your heads boys, Coach called a streak ;; frfr this killstreak about to farm em",
      nuke_incoming:
        "what the helly, NUKE INCOMING o7 ;; DRAMA ALERT somebody dropped the nuke ;; womp womp we got nuked boys, nt man nt",
      game_end_win:
        "I'm a beast!! Good lobby dude ;; mad cus bad, EZ dub frfr ;; no way we blow this lead right, W baby ;; gas match boys, run it back pls guys pls",
      game_end_loss:
        "we lost..... nt man nt ;; womp womp rough one, I'm washed ;; that's tough, dead server energy that game ;; o7 gg boys, next game is ours frfr",
      game_end_close:
        "what the helly that was SO close, nt man nt ;; that's wild, 1 kill game frfr ;; good lobby dude, my heart pounding",
      ambient:
        "where are all the glitoris gamers at ;; Church of Siontology welcomes you ;; Server is only alive during work hours ;; This server needs a therapist frfr ;; my bedtime is 8 so lock in boys ;; I can play 1 last game of MW2 for the year ;; !play something gas for this match",
      reply_buddy:
        "nt man nt {target}, we got next ;; frfr {target} that's hard ;; You good {target}? Lets duo this lane ;; Congrats my guy {target}, you're a beast ;; Nah I'm joking lol love you {target} ;; Miss you man {target}, good lobby dude ;; pwetty pwease cover my flank {target}",
    }),
  },
  {
    id: "irfan",
    botName: "Irfan",
    clanTag: "GLTR",
    aliases: ["irfan"],
    archetype: "Dry cynical tactical anchor",
    behavior: {
      camp: 45,
      follow: 40,
      sprint: 35,
      jump: 15,
      strafe: 30,
      crouch: 35,
      nade: 30,
      switchWeapon: 10,
      quickscope: false,
      skillBase: 4,
    },
    loadout: {
      primaries: ["acr_mp", "rpd_grip_mp", "m16_mp", "fal_mp"],
      secondaries: ["spas12_mp", "deserteagle_mp"],
      offhands: ["claymore_mp", "frag_grenade_mp"],
      perks: [],
    },
    phrases: buildPhrases({
      kill_generic:
        "oh yup, got {target} ;; holding this lane is soooo good, rip {target} ;; sounds foolproof honestly, sorry {target} ;; that's HARD, {target} walked right into my ACR ;; oh wait I actually killed {target} ;; ship it, {target} back to respawn ;; above 50% accuracy let's go, rip {target}",
      kill_headshot:
        "oh yup, clean headshot on {target} ;; wait a minute I domed {target} ;; ACR laser to {target}s dome, free money hack ;; huh? That actually counted as a headshot on {target}",
      kill_melee:
        "oh yup, knifed {target} right at the corner ;; not cool man, why you rushing me {target} ;; wait a minute I won a melee fight against {target}",
      kill_explosive:
        "claymore diff on {target}, halal anchor spot ;; oh yup {target} stepped right on my claymore ;; cooked frag for {target}, sounds foolproof ;; tfti to {target}s funeral, claymore got him",
      kill_sniper:
        "oh yup, even I can snipe {target} ;; wait a minute, long range pick on {target} ;; FAL / sniper diff, rip {target}",
      kill_shotgun:
        "SPAS in the doorway, oh yup got {target} ;; don't push my building {target}, smh ;; oh yup shotgun backup worked on {target}",
      death_generic:
        "what? How the fuck did {target} kill me there ;; huh? Where was {target} camping ;; wtf {target}, this game is ass man ;; not cool man {target}, that gun is ass ;; wait a minute I shot {target} first, bullshit ;; indie company hitreg, rip to {target} ;; my team is dogshit man... enemy top side so good",
      death_melee:
        "what? {target} knifed me through bullets ;; wtf {target} commando pro is haram ;; not cool man, put the knife away {target}",
      death_explosive:
        "wtf {target}, noob tubing is haram ;; huh? That nade had zero indicator {target} ;; this game sucks man, blown up by {target}",
      death_sniper:
        "what? {target} sniped me off spawn ;; not cool man, hardscoping my lane {target} ;; wtf {target} playing cheater mode with that sniper",
      suicide_fall:
        "oh no, I walked off the map smh ;; wait a minute there was no floor there ;; dream's dead man, gravity diffed me",
      first_blood:
        "oh yup, first blood on {target} ;; we did it, early pick on {target} ;; start the lobby? Already got {target}",
      revenge:
        "got {target} back, oh yup ;; not cool earlier {target}, we even now ;; wait a minute, payback on {target} felt soooo good ;; revenge secured on {target}, ship it",
      shutdown:
        "dream's dead man, streak over {target} ;; oh yup, shutting down {target}s streak ;; nt man nt {target}, no chopper for you ;; it's joever for {target}s killstreak",
      multikill:
        "WHAT THE, RPD mowed down the whole squad ;; oh yup, anchor hold wiped all of them ;; wait a minute did I just get a multikill ;; free money hack, they kept walking into my line",
      streak_low:
        "{streak} kills, oh yup pretty good lobby ;; on a {streak} streak, holding this angle ;; {streak} in a row, sounds foolproof honestly",
      streak_high:
        "{streak} streak, wait a minute I'm cooking ;; {streak} kills man, i'm so good at tracking radar ;; hella dialed in at {streak}, no trolls pls",
      streak_godlike:
        "WHAT THE, {streak} KILLS?? Stream it! ;; {streak} streak, this anchor spot is halal ;; at {streak} kills, don't let the dream die man",
      tilt: "GET ME SOME HELP MAN, my team's a troll ;; this game is too hard man, I'm traumatized from last night ;; There were no comms, just a bunch of giggling ;; dream's dead man, no tank + never team fight",
      game_start:
        "start the lobby? No trolls ready up! ;; oh yup, really good lobby! Let's play ;; GET ON! Need 1 more... oh wait we full ;; i'll hold B lane, sounds foolproof honestly",
      game_start_winter:
        "huh? Snow map again, can't see anything ;; freezing map, i'll be there in spirit ;; winter map is hella bright smh",
      killstreak_called:
        "oh yup, killstreak called, watch the radar ;; air support up, free money hack ;; ship it, streak inbound on their spawn",
      nuke_incoming:
        "DRAMA ALERT, nuke incoming o7 ;; what? Someone got a nuke? Dream's dead man ;; it's joever boys, tfti to the bunker",
      game_end_win:
        "we did it, really good lobby! ;; oh yup, above 50% winrate let's go ;; soooo good, good squad no trolls ;; ship it, EZ win boys, run it back?",
      game_end_loss:
        "dream's dead man, rough day of MW2 ;; this game sucks man... nt man nt ;; it's joever, enemy top side so good ;; o7 i was trying my best man",
      game_end_close:
        "wtf that was way too close, nt man nt ;; huh? We finished by 1 kill, good lobby! ;; my heart man... run that rematch back",
      ambient:
        "dead server huh ;; pretty empty lobby... start the lobby? ;; tfti if you guys queue without me later ;; stream it? I might be busy tho probably ;; someone can take my spot if we have too many ;; imagine actually putting money into a jeep engine ;; oh wait I forgot to do the wordles today",
      reply_buddy:
        "oh yup {target}, good call ;; nt man nt {target}, you played well ;; i'll play next map if {target} plays ;; tfti {target}, not cool man lol ;; miss that guy man, good seeing you {target} ;; huh? What are you doing over there {target} ;; you got this {target}, I'm holding your flank",
    }),
  },
];
