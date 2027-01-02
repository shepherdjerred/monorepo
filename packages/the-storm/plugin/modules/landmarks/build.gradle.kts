plugins { id("storm.jooq-conventions") }

dependencies {
  // Where the landmarks stand and what their authors named in them.
  implementation(project(":skylands"))
  // Their mobs have the level of the place, like every other mob there.
  implementation(project(":mobs"))
  implementation(project(":shards"))
  implementation(project(":spells"))
  implementation(project(":skygear"))
}

// The settings tests read the files the server ships.
tasks.test {
  inputs
      .files(
          rootProject.file("../server/owned/plugins/TheStorm/landmarks.json"),
          rootProject.fileTree("../server/owned/plugins/TheStorm/landmarks"),
      )
      .withPropertyName("shippedConfig")
      .withPathSensitivity(PathSensitivity.RELATIVE)
}
