plugins { id("storm.jooq-conventions") }

// Cross-module hooks (all accessed only through each module's app package and optional service
// lookup).
dependencies {
  implementation(project(":arena"))
  implementation(project(":discord"))
  implementation(project(":economy"))
  implementation(project(":mobs"))
  implementation(project(":quests"))
  implementation(project(":snd"))
  implementation(project(":shards"))
  implementation(project(":spells"))
  implementation(project(":towns"))
  implementation(project(":tracks"))
}
