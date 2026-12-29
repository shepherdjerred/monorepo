import * as applyClimate from "./apply-climate-schedule.ts";
import * as climate from "./reconcile-climate.ts";
import * as christmasTree from "./reconcile-christmas-tree.ts";
import * as lock from "./reconcile-lock.ts";
import * as roborock from "./reconcile-roborock.ts";

export const reconcileLock = (): Promise<void> => lock.reconcileLock();
export const reconcileClimate = (): Promise<void> => climate.reconcileClimate();
export const reconcileChristmasTree = (): Promise<void> =>
  christmasTree.reconcileChristmasTree();
export const applyClimateSchedule = (room?: "office"): Promise<void> =>
  applyClimate.applyClimateSchedule(room);
export const reconcileRoborock = (): Promise<void> =>
  roborock.reconcileRoborock();
