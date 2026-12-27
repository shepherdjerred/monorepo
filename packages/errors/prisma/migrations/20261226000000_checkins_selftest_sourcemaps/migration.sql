-- CreateTable: startup check-ins by component and release
CREATE TABLE "check_ins" (
    "id" UUID NOT NULL,
    "project_id" INTEGER NOT NULL,
    "component" TEXT NOT NULL,
    "release" TEXT NOT NULL,
    "environment" TEXT NOT NULL DEFAULT 'production',
    "checked_in_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "check_ins_pkey" PRIMARY KEY ("id")
);

-- CreateTable: synthetic self-test verifications (kept out of issues and alerts)
CREATE TABLE "self_test_verifications" (
    "id" UUID NOT NULL,
    "project_id" INTEGER NOT NULL,
    "event_id" TEXT NOT NULL,
    "component" TEXT NOT NULL,
    "release" TEXT NOT NULL,
    "environment" TEXT NOT NULL DEFAULT 'production',
    "received_fields" JSONB NOT NULL,
    "verified_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "self_test_verifications_pkey" PRIMARY KEY ("id")
);

-- CreateTable: source maps keyed by project, release, and file URL
CREATE TABLE "source_maps" (
    "id" UUID NOT NULL,
    "project_id" INTEGER NOT NULL,
    "release" TEXT NOT NULL,
    "file_url" TEXT NOT NULL,
    "map_json" TEXT NOT NULL,
    "size_bytes" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "source_maps_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "check_ins_project_id_component_release_environment_key" ON "check_ins"("project_id", "component", "release", "environment");
CREATE INDEX "check_ins_release_component_idx" ON "check_ins"("release", "component");
CREATE INDEX "check_ins_project_id_checked_in_at_idx" ON "check_ins"("project_id", "checked_in_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "self_test_verifications_project_id_component_release_env_key" ON "self_test_verifications"("project_id", "component", "release", "environment");
CREATE INDEX "self_test_verifications_release_component_idx" ON "self_test_verifications"("release", "component");
CREATE INDEX "self_test_verifications_project_id_verified_at_idx" ON "self_test_verifications"("project_id", "verified_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "source_maps_project_id_release_file_url_key" ON "source_maps"("project_id", "release", "file_url");
CREATE INDEX "source_maps_project_id_release_idx" ON "source_maps"("project_id", "release");

-- AddForeignKey
ALTER TABLE "check_ins" ADD CONSTRAINT "check_ins_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "self_test_verifications" ADD CONSTRAINT "self_test_verifications_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "source_maps" ADD CONSTRAINT "source_maps_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;
