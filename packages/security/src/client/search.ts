/**
 * URL search param validators for the Security module routes.
 * Kept apart from page modules so Hub's route tree does not eagerly pull page chunks.
 */
import { searchText, zodSearch } from "@shepherdjerred/console-client";
import { z } from "zod";
import {
  ExposureLevelSchema,
  FindingSeveritySchema,
  FindingStatusSchema,
  PointStatusSchema,
  SecurityLaneSchema,
} from "#shared/contract.ts";

const BoolFlagSchema = z.enum(["0", "1"]);

export const securitySurfaceSearch = zodSearch({
  lane: searchText.pipe(SecurityLaneSchema),
  status: searchText.pipe(PointStatusSchema),
  exposure: searchText.pipe(ExposureLevelSchema),
  findings: searchText.pipe(BoolFlagSchema),
  q: searchText,
  point: searchText,
});

export const securityFindingsSearch = zodSearch({
  severity: searchText.pipe(FindingSeveritySchema),
  status: searchText.pipe(FindingStatusSchema),
  category: searchText,
  submodule: searchText,
  focus: searchText.pipe(BoolFlagSchema),
  q: searchText,
  project: searchText,
});

export const securityLearningsSearch = zodSearch({
  submodule: searchText,
  tag: searchText,
  q: searchText,
});
