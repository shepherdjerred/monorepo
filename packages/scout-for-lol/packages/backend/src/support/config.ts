import { z } from "zod";

const ImageReaderTokenSchema = z.string().min(32).optional();

export function configuredSupportImageReaderToken() {
  return ImageReaderTokenSchema.parse(
    Bun.env["SCOUT_SUPPORT_IMAGE_READER_TOKEN"],
  );
}
