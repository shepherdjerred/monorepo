plugins { id("storm.jooq-conventions") }

// Running events are named in the wake post through the discord module's relay port. Rewards pay
// crystals through economy, scrolls through spells and shards through shards; drops read mob
// levels from mobs when it is enabled.
dependencies {
  implementation(project(":discord"))
  implementation(project(":economy"))
  implementation(project(":spells"))
  implementation(project(":shards"))
  implementation(project(":mobs"))
  implementation(project(":titles"))
}

tasks.test {
  inputs
      .file(layout.projectDirectory.file("../../../server/owned/plugins/TheStorm/seasonal.yml"))
      .withPathSensitivity(PathSensitivity.RELATIVE)
      .withPropertyName("ownedSeasonalContent")
}
