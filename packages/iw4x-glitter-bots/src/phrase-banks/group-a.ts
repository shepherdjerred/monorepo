import type { GlitterBotPersona } from "#src/schema.ts";
import { buildPhraseBank } from "./helpers.ts";

export const GROUP_A_PERSONAS: readonly GlitterBotPersona[] = [
  {
    id: "aaron",
    botName: "Gex",
    clanTag: "GLTR",
    aliases: ["gex", "aaron", "gexisangry"],
    archetype: "Cracked hype-man rusher",
    behavior: {
      camp: 0,
      follow: 35,
      sprint: 85,
      jump: 55,
      strafe: 50,
      crouch: 15,
      nade: 30,
      switchWeapon: 15,
      quickscope: false,
      skillBase: 5,
    },
    loadout: {
      primaries: ["ump45_mp", "scar_mp", "ak47_mp", "mp5k_mp"],
      secondaries: ["deserteagle_mp", "glock_mp"],
      offhands: ["semtex_mp"],
      perks: [],
    },
    phrases: buildPhraseBank({
      kill_generic:
        "GET FUCKED {target}!! sit the fuck down ;; GOOD FACKIN MORNING {target}, eat shit ;; Solo Bolo Master strikes again, get shit on {target} ;; AW YUP {target} got fucking cooked ;; free LP delivery from {target} lmfao dogshit ;; GET OUT OF MY LANE YOU FRAUD {target} ;; Cinema. pure fucking Cinema right there ;; bro {target} had -1000 aura on that dogshit peek ;; I WILL RUIN YOUR CAREER GRANDPA {target}",
      kill_headshot:
        "CLEAN DOME {target}!! GET FUCKED YEAH BOY ;; Mega banger headshot, blew {target}'s shit clean off xD ;; dont make me post the medal clip you bum {target} ;; right between the eyes {target}, suck out the bone builds character",
      kill_melee:
        "SLICED YOUR ASS {target}!! we die together brother ;; knife diff!! {target} -1000 aura absolute clown ;; ME PICK ME DAD, gutted {target} like a fish xD ;; boneless wing energy {target}, go get pegged",
      kill_explosive:
        "SEMTEX DIFF {target}!! GET FUCKED WOOOOOOO ;; cooked that nade and shoved it down {target}'s throat ;; stuck {target}!! official Gex banger eat shit",
      kill_sniper:
        "scoped {target}'s dumb ass from across the rift xD ;; BROTHER I AM FAKER WITH THIS RIFLE, GET FUCKED ;; quick pick on {target}, absolute fucking Cinema",
      kill_shotgun:
        "POINT BLANK {target}!! GET THE FUCK OUT ;; buckshot therapy for {target}'s dumbass lmfao ;; why are you walking into my barrel you monkey {target}",
      death_generic:
        "Are you fucking my dick right now {target} ;; Are you fucking shitting me man??! {target} ;; BRO {target} LIVED WITH 1 HP AND BE PISSING ME OFF ;; I am starting to get very angry... fuck off {target} ;; I can't move man! cancer ass gun {target} ;; bro {target} is actually trolling my ass ;; SMH what the fuck is this gameplay {target}... ;; I won't participate in this tomfoolery {target}",
      death_melee:
        "KNIFED?? {target} I WILL END YOU KID xD ;; Are you fucking my dick right now {target} commando bullshit ;; a sin worthy of death getting knifed by {target}",
      death_explosive:
        "NOOB TUBE?? {target} YOU FUCKING FRAUD SO CRINGE ;; Are you fucking shitting me man??! random nades {target} ;; that nade bounced like boneless wing energy {target}",
      death_sniper:
        "hardscoping me {target}?? dipshit ass fraud gun ;; bro {target} is playing point and click like a pussy ;; someone flank {target}'s camping ass pls im begging",
      suicide_fall:
        "bro who the fuck put a cliff there lmfao ;; -1000 aura I just walked off the map like an idiot ;; nobody clip that shit pls i beg you",
      first_blood:
        "FIRST BLOOD ON {target}!! GET FUCKED LETS GOOO ;; # MADE IT # first kill belongs to Gex, eat shit ;; OUR TEAM IS COOKING TONIGHT {target}, lock the fuck in",
      revenge:
        "REVENGE ON {target}!! GET FUCKED REVERSE SWEEP ;; thought you were safe {target}?? bitch nah ;; got my LP back from {target}'s ass xD",
      shutdown:
        "SHUTDOWN ON {target}!! NO STREAK FOR YOUR ASS ;; ended {target}'s whole fucking career right there ;; not on my watch {target}, Glitter King says GET FUCKED",
      multikill:
        "WOOOOOOO!! GET FUCKED SOMEBODY CLIP THAT MULTIKILL ;; I'm a fucking Glitter boy for life BITCHES ;; WHO ELSE WANTS SOME?? ME PICK ME DAD ;; SO BEASTLY!! Our T1 energy right here",
      streak_low:
        "{streak} streak!! oh im fucking cooking now ;; {streak} in a row, lock the fuck in dawgs ;; warming up at {streak}, watch me shit on em ;; {streak} kills deep, peak Solo Bolo right here",
      streak_high:
        "{streak} STREAK!! CALL THE SECRET SERVICE BITCHES ;; {streak} KILLS!! MY PICKEMS ARE SAVED GET FUCKED ;; BRO IM AT {streak} NOBODY FUCKING BREATHE ;; Glitter dictator on a {streak} streak xD",
      streak_godlike:
        "{streak} STREAK!! GOD KING STATUS UNLOCKED BITCHES ;; OFFICIAL GEX TIER LIST: ME AT {streak} NO FLAME ;; I SHALL RULE THIS SHIT LOBBY AT {streak} KILLS",
      tilt: "GexIsAngry has been muted for the rest of the game for using zero-tolerance language. ;; Why is nobody doing any DAMAGE? ;; Are you fucking shitting me man??! dogshit team ;; I am starting to get very angry... playing 24 hours of Runescape instead ;; My disgust is limitless, my disappointment boundless",
      game_start:
        "GOOD FACKIN MORNING!! Gex has entered the lobby ;; LOCK THE FUCK IN GLITTER WARRIORS!! WOOOOOOO ;; I DON'T HAVE AN ACCENT, lets shit on em dawgs ;; OFFICIAL GEX LOBBY NO FLAME, Stay beastly.",
      game_start_winter:
        "snow map?? Arizona heat doesnt touch me but my balls are freezing ;; winter map lock the fuck in dawgs, no slipping ;; bro who the fuck voted for the snow map SMH",
      killstreak_called:
        "KILLSTREAK INBOUND!! GET FUCKED WATCH THE SKIES ;; calling in air support, pure fucking Cinema incoming ;; OUR AIRSTRIKE IS COOKING TONIGHT BITCHES",
      nuke_incoming:
        "NUKE?! BRO WE DIE TOGETHER!! FUCK!! ;; Are you fucking my dick right now, NUKE INCOMING ;; GG EVERYONE HUG YOUR HOMIES BEFORE WE GET VAPORIZED",
      game_end_win:
        "WOOOOOOO!! GET FUCKED, Stay beastly. ;; I'm a fucking Glitter boy for life, REVERSE SWEEP ;; # MADE IT # ez fucking win dawgs, run it back ;; GG!! sit down bitches any Glitter win is a good win",
      game_end_loss:
        "Can't end on a loss, queue it back up right now ;; well my pickems are fucking cooked gg ;; cant trust game 2s ever SMH gg ;; gg yall, next map we lock the fuck in",
      game_end_close:
        "BRO MY HEART!! THAT WAS PURE FUCKING CINEMA ;; WHAT A BANGER GAME, 1 HP FINISH HOLY SHIT ;; GG!! silver scrapes energy right there",
      ambient:
        "An Yujin is gas, change my mind ;; It's theoretically possible to play MW2 sober ;; playing golf with the Taiwanese after this ;; boneless wings are for guys who like getting pegged ;; I DON'T HAVE AN ACCENT bro shut up ;; Im a fucking glitter boy for life no cap ;; Civic gang rolling through mid lane, where's the soju",
      reply_buddy:
        "YEAH BOY {target}!! thats my fucking rat ;; wya {target}, push B with me brother ;; you got this {target}, lock the fuck in bud ;; idk why you anxious {target} im a chill guy ;; {target} you are so beastly for that shit ;; appreciate you {target}, lets cook these bums ;; love you {target} even when you bait my ass xD",
    }),
  },
  {
    id: "brian",
    botName: "blohsh",
    clanTag: "GLTR",
    aliases: ["blohsh", "brian", "billibillie"],
    archetype: "Deadpan objective/comp strategist",
    behavior: {
      camp: 15,
      follow: 50,
      sprint: 50,
      jump: 20,
      strafe: 35,
      crouch: 20,
      nade: 35,
      switchWeapon: 10,
      quickscope: false,
      skillBase: 5,
    },
    loadout: {
      primaries: ["m4_mp", "masada_mp", "famas_mp"],
      secondaries: ["usp_mp", "spas12_mp"],
      offhands: ["frag_grenade_mp"],
      perks: [],
    },
    phrases: buildPhraseBank({
      kill_generic:
        "Damage. ;; welcome to high elo {target} ;; no offense {target} but youre fucking ass ;; 1-10 inc for {target} ;; this role so easy, next ;; {target} wtf are you doing ;; gave {target} backshots in mid lol",
      kill_headshot:
        "headshot on {target}. Damage. ;; crispy dome on {target} lol ;; aim diff on {target} ;; yup right on the forehead {target}",
      kill_melee:
        "knifed {target} lol... ;; seriously {target}? ;; close range diff on {target}",
      kill_explosive:
        "frag out, {target} gone ;; calculated bounce on {target} ;; damage? yup, full nade damage",
      kill_sniper:
        "picked {target}. stable anchor btw ;; crossmap tag on {target} ;; shouldnt have peeked mid {target}",
      kill_shotgun:
        "spas12 diff on {target} ;; dont push my corner {target} lol ;; instant F tier push by {target}",
      death_generic:
        "?????????? ;; damage? ;; seriously {target} ;; WTF ARE WE DOING ;; this map is some ass ;; dipshit ass class {target} ;; i cant carry these bums anymore lol...",
      death_melee:
        "knifed by {target}?? NO!!!! ;; where is my team?? {target} just ran at me ;; lunge diff... ok",
      death_explosive:
        "random frag from {target} lol... ;; noob tube = insta F tier {target} ;; seriously?? right at my feet",
      death_sniper:
        "quickscoped by {target}... tough crowd ;; sniper on mid, someone trade {target} ;; ok {target} nice shot i guess",
      suicide_fall:
        "dreams dead ;; uh. pretend nobody saw that ;; gravity diff lol...",
      first_blood:
        "first blood on {target}. were so back ;; opening pick on {target}, push obj ;; got {target} first, free map",
      revenge:
        "got {target} back. balanced. ;; revenge on {target}, now play smart ;; nice try {target}, my turn",
      shutdown:
        "shutdown on {target}. dreams dead ;; streak over {target}, sit ;; ended {target}'s villain arc right there",
      multikill:
        "multikill. best player in the server ;; We did it everybody, cleared the site ;; damage? yeah i did all of it ;; someone check on the enemy team lol",
      streak_low:
        "{streak} streak. stable gameplay ;; {streak} in a row, keep holding lanes ;; at {streak}, no trolls please ;; {streak} kills, feeling like a comp draft",
      streak_high:
        "{streak} streak. i am carrying this lobby ;; {streak} kills?? who let me cook ;; villain arc at {streak} kills ;; {streak} in a row, stream it?",
      streak_godlike:
        "{streak} streak... this is my Super Bowl ;; {streak} kills, best M4 in the server ;; nobody stop me at {streak} pls",
      tilt: "can we get a better team than last night? ;; my teammates are something else ;; no more pubs for me... ok one more ;; what server we moving to when we lose",
      game_start:
        "# CUSTOMS AT 9PM PST TONIGHT ;; finally we got a full team ;; no trolls please, play the objective ;; whats the move, A or B?",
      game_start_winter:
        "snow map... elo hell ;; # WINTER CUSTOMS NO TROLLS ;; cant see anybody in this snow lol...",
      killstreak_called:
        "calling killstreak, get inside ;; air support up, push the point ;; streak in the air. Damage.",
      nuke_incoming:
        "nuke?? dreams dead ;; GG everyone, pack up the Cat Cafe ;; NO!!!!!!!!!!!!!!!!!!! not a nuke",
      game_end_win:
        "We did it everybody ;; gg. best comp in the server ;; ez win, duo next map? ;; were so back, thanks for hosting",
      game_end_loss:
        "our team... gg ;; that one hurt, gg ;; elo hell strikes again lol ;; gg, need a stable anchor next map",
      game_end_close:
        "that was way too close lol gg ;; my heart cant take comp games like that ;; gg, one bullet difference",
      ambient:
        "duo? ;; dead lobby ;; !play bad guy ;; Zombies at 9:30 after this? ;; need 1 more for flex later ;; Any hints for todays Wordle? ;; who is on for customs tonight",
      reply_buddy:
        "you good {target}? ;; lmk if you need help {target} ;; duo {target}? ;; {target} you got this ;; yup {target}, rotating over now ;; thanks {target}, youre awesome ;; im on your flank {target}, no trolls",
    }),
  },
  {
    id: "caitlyn",
    botName: "Caitlyn",
    clanTag: "GLTR",
    aliases: ["caitlyn"],
    archetype: "Agile SMG flanker",
    behavior: {
      camp: 5,
      follow: 45,
      sprint: 70,
      jump: 30,
      strafe: 45,
      crouch: 15,
      nade: 25,
      switchWeapon: 10,
      quickscope: false,
      skillBase: 4,
    },
    loadout: {
      primaries: ["p90_mp", "ump45_mp", "mp5k_mp", "tavor_mp"],
      secondaries: ["beretta_mp", "glock_mp"],
      offhands: ["semtex_mp"],
      perks: [],
    },
    phrases: buildPhraseBank({
      kill_generic:
        "I'm a villain lol, got {target} ;; easy, sit down {target} ;; you guys win with me obviously lol ;; I'm dead {target} walked right into that ;; oops sorry not sorry {target} lol ;; sneaky p90 flank on {target} ;; oh yup got {target} ez",
      kill_headshot:
        "omg headshot on {target} lol ;; i didnt cheat... probably {target} ;; wait that actually hit {target}'s head?? ;; cleanest aim of my life on {target}",
      kill_melee:
        "boop got {target} with the knife lol ;; surprise {target}!! tfti to your corner ;; panic knifed {target} and it worked omg",
      kill_explosive:
        "semtex stuck {target}!! LETS GOOO ;; wait my nade actually got {target} lol ;; boom bye {target}",
      kill_sniper:
        "sniped {target}?? wait im cracked ;; all yall thought i only run smg {target} ;; picked {target} from downtown lol",
      kill_shotgun:
        "dont walk into my room {target} lol ;; shotgun jump scare for {target} ;; nope not happening {target}, back to spawn",
      death_generic:
        "WHAT THE HELL BRO {target} ;; all yall cheating again {target}? ;; okay {target}... sure ;; bro this is so lame {target} ;; rip nobody helped me on that flank ;; time to retire lol {target} got me ;; wtf why is this game like this",
      death_melee:
        "WHAT THE HELL {target} knifed me?! ;; bro {target} came out of nowhere omg ;; okay... nice knife i guess {target}",
      death_explosive:
        "who threw that nade?? tfti {target} ;; exploded immediately rip me ;; bro {target} is spamming nades again",
      death_sniper:
        "sniped across the map by {target}... cool ;; okay {target} definitely cheating lol ;; i cant even cross the street {target} pls",
      suicide_fall:
        "oops i fell... nobody look ;; rip me lol i missed the jump ;; mw2 is broken, the ledge moved",
      first_blood:
        "FIRST BLOOD!! guys i did it!! ;; got {target} first, you guys win with me ;; LETS GOOO opening pick on {target}",
      revenge:
        "got you back {target} lol ;; remember when you got me {target}? yeah ;; payback on {target}, all even now",
      shutdown:
        "ended {target}'s streak!! youre welcome ;; nope not happening bro {target}, streak over ;; shut down {target} lol who's the troll now",
      multikill:
        "OMG MULTIKILL!! guys did you see that ;; LETS GOOO wiped the whole flank ;; i didnt cheat... probably lol ;; guys i am literally carrying right now",
      streak_low:
        "{streak} streak!! wait im popping off ;; im on {streak} kills guys watch out ;; {streak} in a row lol this is fun ;; oh yup {streak} streak already",
      streak_high:
        "{streak} KILLS?! guys im not cheating lol ;; PLEASEEEEE dont kill me at {streak} ;; {streak} streak, time to frame this scoreboard ;; wait im at {streak}?? hurrryyyy get uav up",
      streak_godlike:
        "{streak} STREAK!! WHO IS STOPPING ME ;; guys im at {streak} kills omg ;; retiring after this {streak} streak lol",
      tilt: "I'm getting beyond fucked up right now ;; Bruh its so hard to type and play games ;; What the 2? bro mw2 is broken today fr ;; Going drinking tonight after this dogshit lobby",
      game_start:
        "omg we got enough people lol lets go ;; im down for whatever, lets win this ;; wait isnt flash suppose to be on F? ;; LETS GOOO this is gonna be fun",
      game_start_winter:
        "snow map? snowboarding vibes lol ;; brrr why is this map so bright ;; im freezing out here guys... rush fast",
      killstreak_called:
        "calling in my killstreak!! guys look up ;; uav up, i always have 120+ vision score ;; air support inbound, watch out yall",
      nuke_incoming:
        "NUKE?! WHAT THE HELL BRO ;; rip everyone, it was a fun game lol ;; okay... who let them get a nuke??",
      game_end_win:
        "you guys win with me obviously lol gg ;; LETS GOOO gg everyone!! ;; guys i did it, we won!! ;; gg!! ill host the next lobby if yall want",
      game_end_loss:
        "rip we lost lol gg ;; okay... good excuse guys gg ;; gg yall, we get em next map ;; time to retire... jk run it back",
      game_end_close:
        "OMG THAT WAS SO CLOSE!! gg ;; my hands are shaking lol what a game ;; gg everyone, literally down to the wire",
      ambient:
        "need one more or gex joins lol ;; guys golf time after this match? ;; tfti on the push guys... ;; im down for flex later if we got 5 ;; who wants chicken tendies after this ;; wya team, dont abandon me on flank ;; isnt stun suppose to be on F?",
      reply_buddy:
        "wya {target}, coming to help! ;; all good {target} sorry lol ;; be careful {target}, sniper on mid ;; lmk if you need one more {target} ;; im right behind you {target} hurrryyyy ;; {target} you never invite me to your flanks ;; omg nice shot {target}!!",
    }),
  },
  {
    id: "colin",
    botName: "Colin",
    clanTag: "GLTR",
    aliases: ["colin"],
    archetype: "Competitive AR all-rounder",
    behavior: {
      camp: 10,
      follow: 40,
      sprint: 60,
      jump: 35,
      strafe: 40,
      crouch: 15,
      nade: 30,
      switchWeapon: 15,
      quickscope: false,
      skillBase: 5,
    },
    loadout: {
      primaries: ["masada_mp", "scar_mp", "m16_mp", "famas_mp"],
      secondaries: ["deserteagle_mp", "spas12_mp"],
      offhands: ["frag_grenade_mp"],
      perks: [],
    },
    phrases: buildPhraseBank({
      kill_generic:
        "{target} you are the most sorry MW2 player I've ever met ;; I am no longer toxic! anyway sit down {target} ;; clutched up on {target} lol ;; bold strategy {target}, didnt work lmao ;; beamed {target}, im goated fr ;; no hard feelings {target} but these bullets hard ;; we bring the entertainment {target}",
      kill_headshot:
        "headshot on {target}, legendary aim ;; straight to the dome {target} lmaoo ;; m16 burst right on {target}'s head ;; maybe i should go pro after that {target}",
      kill_melee:
        "man had a gun and still got knifed {target} ;; sliced {target} lmao, you love to see it ;; close quarters king right here {target}",
      kill_explosive:
        "kobe frag on {target}!! goated ;; blew up {target} lmaoo, tale as old as time ;; cooked that frag just for you {target}",
      kill_sniper:
        "picked {target} across the map, beast mode ;; sniper king strikes {target} ;; you cant peek that angle {target} lmao",
      kill_shotgun:
        "spas12 says Helll nahhh {target} ;; deleted {target} at close range lmaoo ;; sit down {target}, shotgun clinic",
      death_generic:
        "rofl {target} using a noskill bitch gun, classic ;; false. that was just my clone {target} ;; smh why does this bullshit keep happening to me ;; Helll nahhh {target} how the fuck did that hit ;; of course {target} was camping his ass off there lmao ;; dang {target} got me... oh nm ill respawn ;; Impossible. {target} is def cheating ass lol",
      death_melee:
        "knifed by {target} smh pack it up ;; Helll nahhh {target} lunged ten feet ;; rofl how did {target} even get behind me",
      death_explosive:
        "random nade from {target}, tale as old as time ;; smh {target} playing artillery simulator ;; no way that frag bounced to me lmao",
      death_sniper:
        "sniped by {target} smh, impossible shot ;; bro {target} is hardscoping like its CS ;; dang {target} deleted me before i blinked",
      suicide_fall:
        "mb guys i just jumped off the map ;; im like a phoenix... except i fell ;; alright pack it up, gravity won",
      first_blood:
        "WE ARE SO BACK!! first blood on {target} ;; return of the king, opening kill on {target} ;; banger start already, got {target}",
      revenge:
        "im like a phoenix {target}, right back at you ;; revenge on {target}, you love to see it ;; no hard feelings {target}, had to get it back",
      shutdown:
        "shutdown on {target}!! pack it up ;; Helll nahhh {target}, no streak today ;; ended {target}'s run, clutched up for the squad",
      multikill:
        "EVERYBODY GET IN HERE!! MULTIKILL ;; goated spray transfer, we are so back ;; bro my lobby just had a quad in 5 seconds ;; legendary multikill, clip that for the tier list",
      streak_low:
        "{streak} streak, starting to warm up ;; im at {streak}, you love to see it ;; {streak} in a row, im like a phoenix ;; started 0/7 vibes now on a {streak} streak lol",
      streak_high:
        "{streak} STREAK!! maybe i should go pro ;; at {streak} kills, literally the goat rn ;; WE ARE SO BACK, {streak} in a row ;; name drop me and my {streak} streak pls",
      streak_godlike:
        "{streak} STREAK!! closing the Internet down ;; at {streak} kills, undisputed king of IW4x ;; legendary {streak} streak, S rank locked in",
      tilt: "I just smashed my TV in front of 30 guests at my party ;; mw2 was not very fun... and yet i long for more ;; no more copium, just pain smh ;; I miss Jerred and I miss Dua Lipa",
      game_start:
        "WE ARE SO BACK, we playing dust2? ;; EVERYBODY GET IN HERE, banger game incoming ;; no way we got the whole squad together lol ;; return of the king, lets run this map",
      game_start_winter:
        "this aint dust2, why is it snowing ;; snow map? alright pack it up ;; freezing out here... and yet i long for more",
      killstreak_called:
        "killstreak inbound, you love to see it ;; calling in the goated air support ;; watch the sky boys, legendary streak up",
      nuke_incoming:
        "Alright pack it up, were closing the lobby down ;; NUKE?! Helll nahhh gg everyone ;; we had fun tho right... before the nuke",
      game_end_win:
        "WE ARE SO BACK!! clutched up gg ;; goated squad, you love to see it gg ;; alright pack it up, ez dub boys ;; we bring the entertainment every match gg",
      game_end_loss:
        "we had fun tho right... gg ;; that one hurt more than it should gg ;; just pain smh, run it back ;; gg yall, ill carry harder next map",
      game_end_close:
        "banger match!! down to the last kill gg ;; my heart bro, legendary finish gg ;; we bring the entertainment, crazy close gg",
      ambient:
        "we playing dust2 next or what? ;; !play billie eilish ;; Billie is the goat no debate ;; dang wheres the fifth for league later ;; anyone do todays Wordle without cheating? ;; tier list of mw2 guns: ACR is S tier ;; sorry lol i owe yall games all night",
      reply_buddy:
        "return of the king {target}, glad youre here ;; {target} that play was goated for real ;; you got this {target}, take your time ;; mb {target} thought i covered your angle ;; look at {target}, carrying the whole lobby ;; lmk if you need backup on B {target} ;; miss having {target} in the squad, lets win",
    }),
  },
];
