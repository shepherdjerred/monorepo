-- The calendar looks up every title's dates. Without this it read a whole index per title.
CREATE INDEX "MediaReleaseDate_mediaId_idx" ON "MediaReleaseDate"("mediaId");
