/** Where every arm runs. The trunk needs to know, to leave room for them. */
import { holds, type Limb, type Point, type Reach } from "./form.ts";
import { lames } from "./plate.ts";

export type Pose = readonly [shoulder: Point, elbow: Point, hand: Point];

export const POSES = {
  raised: [
    [20, 25, 0],
    [21, 34, 5],
    [19, 43, 8],
  ],
  shield: [
    [20, 19, -1],
    [21, 10, 3],
    [17, 9, 12],
  ],
  halberd: [
    [-20, 19, -1],
    [-21, 10, 2],
    [-21, 9, 10],
  ],
  sword: [
    [-20, 19, -1],
    [-21, 10, 3],
    [-19, 10, 11],
  ],
} as const satisfies Record<string, Pose>;

/** Upper arm, forearm and elbow cop. */
export function armPieces([shoulder, elbow, hand]: Pose): Limb[] {
  const [x, y, z] = elbow;
  return [
    { from: shoulder, to: elbow, size: lames([4.2, 4.4], 0.6, 5), power: 3 },
    { from: elbow, to: hand, size: lames([3.9, 4.1], 0.9, 6), power: 3 },
    {
      from: [x, y - 3, z],
      to: [x, y + 3, z],
      size: (s) => [5.2 - Math.abs(s - 3) * 0.5, 5.4 - Math.abs(s - 3) * 0.5],
    },
  ];
}

/** True where some arm could be, in any pose. */
export const inArms = holds(Object.values(POSES).flatMap((p) => armPieces(p)));

/** The raised knee of the kneeling pose comes up past the hips here. */
export function inKnee([x, y, z]: Point): boolean {
  return y < 7 && Math.hypot(x + 10, z - 15) <= 7.9;
}

/** The room in the belly. */
export const BELLY: Limb = {
  from: [0, 0, 0],
  to: [0, 7, 0],
  size: () => [8.6, 6.7],
  power: 4,
};

/** Where the way up comes through the floor of the belly: the lowest cells of
 * the room here belong to the legs, as the hole differs with the pose. */
export const HATCH: readonly [Reach, Reach, Reach] = [
  [-8, -4],
  [0, 0],
  [-1, 6],
];
const inBelly = holds([BELLY]);
export function inHatch(at: Point): boolean {
  const inside = HATCH.every(([low, high], i) => {
    const v = at[i] ?? 0;
    return v >= low && v <= high;
  });
  return inside && inBelly(at);
}
