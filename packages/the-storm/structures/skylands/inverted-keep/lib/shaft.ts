import { kit, type Part } from "./kit.ts";
import { shaftLining, spiral } from "./stair.ts";

export const shaft: Part = (ctx, dy = 0) => {
  const k = kit(ctx, dy);
  shaftLining(k, 0);
  spiral(k, 0);
};
