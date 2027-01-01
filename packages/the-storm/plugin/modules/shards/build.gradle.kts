plugins { id("storm.module-conventions") }

// The shipped shards.yml is parsed by a test, so it is a test input.
val shippedConfig = file("../../../server/owned/plugins/TheStorm/shards.yml")

tasks.test {
  inputs
      .file(shippedConfig)
      .withPropertyName("shippedConfig")
      .withPathSensitivity(PathSensitivity.RELATIVE)
  systemProperty("thestorm.shards.config", shippedConfig.relativeTo(workingDir).path)
}
