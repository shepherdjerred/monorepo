plugins { id("storm.jooq-conventions") }

val libs = the<VersionCatalogsExtension>().named("libs")

dependencies {
  // Story and questline completions are announced through the discord module's relay port.
  implementation(project(":discord"))
  // Quest givers, turn-ins and markers go through the NPCs' app ports.
  implementation(project(":npcs"))
  // Crystal rewards are paid through the economy's Wallets port.
  implementation(project(":economy"))
  // Quests pause for players in an arena, asked through its ArenaPresence port.
  implementation(project(":arena"))
  // Level objectives and track conditions read the tracks' TrackLevels port.
  implementation(project(":tracks"))
  // Quest spellbook rewards use the spells module's item factory.
  implementation(project(":spells"))
  // Ink dialogue is compiled from repository-owned source at module enable.
  implementation(libs.findLibrary("ink-runtime").get())
  implementation(libs.findLibrary("ink-compiler").get())
  // LuckPerms is on the server; permission and spell rewards are LuckPerms nodes.
  compileOnly(libs.findLibrary("luckperms-api").get())
}

// The shipped-content tests read the repository-owned server files; declaring them as inputs
// makes a content change rerun the tests instead of reusing a cached result.
tasks.test {
  // The SnD bots' nav.sndnav artifacts are fetched build output. These tests read
  // the owned config and quest content without consuming the generated nav meshes.
  inputs
      .files(
          fileTree(layout.projectDirectory.dir("../../../server/owned/plugins/TheStorm")) {
            exclude("snd/**/nav.sndnav")
          },
      )
      .withPathSensitivity(PathSensitivity.RELATIVE)
      .withPropertyName("ownedContent")
}
