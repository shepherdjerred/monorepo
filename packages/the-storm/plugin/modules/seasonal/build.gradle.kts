plugins { id("storm.jooq-conventions") }

// Running events are named in the start post through the discord module's relay port. Rewards pay
// crystals through economy, scrolls through spells and shards through shards; drops read mob
// levels from mobs when it is enabled.
dependencies {
  implementation(project(":discord"))
  implementation(project(":messages"))
  implementation(project(":economy"))
  implementation(project(":spells"))
  implementation(project(":shards"))
  implementation(project(":mobs"))
  implementation(project(":quests"))
  implementation(project(":shops"))
  implementation(project(":skills"))
  implementation(project(":titles"))
}

tasks.test {
  inputs
      .files(
          listOf("seasonal.yml", "winter-vigil-fountain.json", "fountain-reconcile.json").map {
            layout.projectDirectory.file("../../../server/owned/plugins/TheStorm/$it")
          },
      )
      .withPathSensitivity(PathSensitivity.RELATIVE)
      .withPropertyName("ownedSeasonalContent")
}
