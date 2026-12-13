import { assign, createActor, setup } from "xstate";
import { applyCommand } from "#engine/core/apply.ts";
import { canHandOffOverlap } from "#engine/core/overlap.ts";
import { createInitialGameState } from "#engine/setup/create-game.ts";
import type { ScytheCommand } from "#engine/types/commands.ts";
import type { LedgerDelta, UndoBarrierReason } from "#engine/types/ledger.ts";
import type { CanonicalGameState } from "#engine/types/state.ts";

export type ScytheMachineContext = {
  readonly game: CanonicalGameState;
  readonly lastDeltas: readonly LedgerDelta[];
  readonly lastUndoBarrier: UndoBarrierReason | null;
  readonly lastError: string | null;
};

export type ScytheMachineInput = {
  readonly initialGame: CanonicalGameState;
};

const DEFAULT_GAME = createInitialGameState({
  seed: 1,
  config: {
    playerCount: 2,
    banBrokenCombos: true,
    enableCoinAuction: false,
    allowSimultaneousOverlap: true,
    hotseatMode: false,
  },
  seats: [{ displayName: "P1" }, { displayName: "P2" }],
});

// Single annotated holder variable required by monorepo custom-rules/no-type-assertions.
const scytheMachineTypes: {
  context: ScytheMachineContext;
  events: ScytheCommand;
  input: ScytheMachineInput;
} = {
  context: {
    game: DEFAULT_GAME,
    lastDeltas: [],
    lastUndoBarrier: null,
    lastError: null,
  },
  events: { type: "END_TURN", seatIndex: 0 },
  input: { initialGame: DEFAULT_GAME },
};

function canRunCommand(
  game: CanonicalGameState,
  event: ScytheCommand,
): boolean {
  try {
    applyCommand(game, event);
    return true;
  } catch {
    return false;
  }
}

export const scytheMachine = setup({
  types: scytheMachineTypes,
  guards: {
    isAuctionPhase: ({ context }) => context.game.phase === "auction",
    isGameOver: ({ context }) => context.game.phase === "game_over",
    isOverlappedTurn: ({ context }) =>
      context.game.phase === "playing" &&
      context.game.turn.overlapPriorSeat !== null,
    isCombatPreCombat: ({ context }) =>
      context.game.turn.activeCombat?.stage === "pre_combat",
    isCombatSealedBid: ({ context }) =>
      context.game.turn.activeCombat?.stage === "sealed_bid",
    isCombatChooseHex: ({ context }) =>
      context.game.turn.activeCombat === null &&
      context.game.turn.pendingCombats.length > 1,
    isPendingEncounter: ({ context }) =>
      context.game.turn.pendingEncounter !== null,
    isPendingFactoryClaim: ({ context }) =>
      context.game.turn.pendingFactoryClaim,
    isBottomRowPhase: ({ context }) =>
      context.game.turn.topRowCompleted &&
      context.game.turn.activeCombat === null &&
      context.game.turn.pendingCombats.length === 0 &&
      context.game.turn.pendingEncounter === null &&
      !context.game.turn.pendingFactoryClaim,
    isTopRowPhase: ({ context }) =>
      context.game.turn.selectedSectionIndex !== null &&
      !context.game.turn.topRowCompleted,
    isValidCommand: ({ context, event }) => canRunCommand(context.game, event),
    isPriorBottomDone: ({ context }) =>
      context.game.turn.overlapPriorSeat === null,
    isAttackerBidLocked: ({ context }) =>
      context.game.turn.activeCombat?.attackerBid !== null,
    isDefenderBidLocked: ({ context }) =>
      context.game.turn.activeCombat?.defenderBid !== null,
    canOverlapHandoff: ({ context }) => canHandOffOverlap(context.game),
  },
  actions: {
    applyGameCommand: assign(({ context, event }) => {
      const res = applyCommand(context.game, event);
      return {
        game: res.nextState,
        lastDeltas: res.deltas,
        lastUndoBarrier: res.undoBarrier,
        lastError: null,
      };
    }),
  },
}).createMachine({
  id: "scythe",
  initial: "setupCheck",
  context: ({ input }) => ({
    game: input.initialGame,
    lastDeltas: [],
    lastUndoBarrier: null,
    lastError: null,
  }),
  states: {
    setupCheck: {
      always: [
        { guard: "isAuctionPhase", target: "auction" },
        { guard: "isGameOver", target: "gameOver" },
        { target: "playing" },
      ],
    },
    auction: {
      on: {
        PLACE_AUCTION_BID: {
          guard: "isValidCommand",
          actions: "applyGameCommand",
          target: "playingRouter",
        },
      },
    },
    playingRouter: {
      always: [
        { guard: "isGameOver", target: "gameOver" },
        { guard: "isAuctionPhase", target: "auction" },
        { guard: "isOverlappedTurn", target: "playing.overlappedTurn" },
        { target: "playing" },
      ],
    },
    playing: {
      initial: "singleTurn",
      on: {
        CLAIM_OBJECTIVE: {
          guard: "isValidCommand",
          actions: "applyGameCommand",
          target: ".routeState",
        },
      },
      states: {
        routeState: {
          always: [
            { guard: "isGameOver", target: "#scythe.gameOver" },
            { guard: "isOverlappedTurn", target: "overlappedTurn" },
            {
              guard: "isCombatChooseHex",
              target: "singleTurn.combat.chooseHex",
            },
            {
              guard: "isCombatPreCombat",
              target: "singleTurn.combat.preCombat",
            },
            {
              guard: "isCombatSealedBid",
              target: "singleTurn.combat.sealedBid",
            },
            { guard: "isPendingEncounter", target: "singleTurn.encounter" },
            {
              guard: "isPendingFactoryClaim",
              target: "singleTurn.factoryClaim",
            },
            { guard: "isBottomRowPhase", target: "singleTurn.bottomRowOrEnd" },
            { guard: "isTopRowPhase", target: "singleTurn.topRow" },
            { target: "singleTurn.choosingSection" },
          ],
        },
        singleTurn: {
          initial: "choosingSection",
          states: {
            choosingSection: {
              on: {
                CHOOSE_SECTION: {
                  guard: "isValidCommand",
                  actions: "applyGameCommand",
                  target: "#scythe.playing.routeState",
                },
              },
            },
            topRow: {
              on: {
                TOP_MOVE: {
                  guard: "isValidCommand",
                  actions: "applyGameCommand",
                  target: "#scythe.playing.routeState",
                },
                TOP_BOLSTER: {
                  guard: "isValidCommand",
                  actions: "applyGameCommand",
                  target: "#scythe.playing.routeState",
                },
                TOP_TRADE: {
                  guard: "isValidCommand",
                  actions: "applyGameCommand",
                  target: "#scythe.playing.routeState",
                },
                TOP_PRODUCE: {
                  guard: "isValidCommand",
                  actions: "applyGameCommand",
                  target: "#scythe.playing.routeState",
                },
                TOP_FACTORY: {
                  guard: "isValidCommand",
                  actions: "applyGameCommand",
                  target: "#scythe.playing.routeState",
                },
                SKIP_TOP_ROW: {
                  guard: "isValidCommand",
                  actions: "applyGameCommand",
                  target: "#scythe.playing.routeState",
                },
              },
            },
            combat: {
              initial: "chooseHex",
              states: {
                chooseHex: {
                  on: {
                    SELECT_COMBAT_HEX: {
                      guard: "isValidCommand",
                      actions: "applyGameCommand",
                      target: "#scythe.playing.routeState",
                    },
                  },
                },
                preCombat: {
                  on: {
                    DECIDE_ARTILLERY: {
                      guard: "isValidCommand",
                      actions: "applyGameCommand",
                      target: "#scythe.playing.routeState",
                    },
                  },
                },
                sealedBid: {
                  type: "parallel",
                  states: {
                    attacker: {
                      initial: "pending",
                      states: {
                        pending: {
                          always: {
                            guard: "isAttackerBidLocked",
                            target: "locked",
                          },
                        },
                        locked: { type: "final" },
                      },
                    },
                    defender: {
                      initial: "pending",
                      states: {
                        pending: {
                          always: {
                            guard: "isDefenderBidLocked",
                            target: "locked",
                          },
                        },
                        locked: { type: "final" },
                      },
                    },
                  },
                  on: {
                    SUBMIT_COMBAT_BID: {
                      guard: "isValidCommand",
                      actions: "applyGameCommand",
                      target: "#scythe.playing.routeState",
                    },
                  },
                },
              },
            },
            encounter: {
              on: {
                RESOLVE_ENCOUNTER: {
                  guard: "isValidCommand",
                  actions: "applyGameCommand",
                  target: "#scythe.playing.routeState",
                },
                FINISH_ENCOUNTER: {
                  guard: "isValidCommand",
                  actions: "applyGameCommand",
                  target: "#scythe.playing.routeState",
                },
              },
            },
            factoryClaim: {
              on: {
                CLAIM_FACTORY_CARD: {
                  guard: "isValidCommand",
                  actions: "applyGameCommand",
                  target: "#scythe.playing.routeState",
                },
              },
            },
            bottomRowOrEnd: {
              on: {
                BOTTOM_UPGRADE: {
                  guard: "isValidCommand",
                  actions: "applyGameCommand",
                  target: "#scythe.playing.routeState",
                },
                BOTTOM_DEPLOY: {
                  guard: "isValidCommand",
                  actions: "applyGameCommand",
                  target: "#scythe.playing.routeState",
                },
                BOTTOM_BUILD: {
                  guard: "isValidCommand",
                  actions: "applyGameCommand",
                  target: "#scythe.playing.routeState",
                },
                BOTTOM_ENLIST: {
                  guard: "isValidCommand",
                  actions: "applyGameCommand",
                  target: "#scythe.playing.routeState",
                },
                BOTTOM_REWARDS_ONLY: {
                  guard: "isValidCommand",
                  actions: "applyGameCommand",
                  target: "#scythe.playing.routeState",
                },
                BOTTOM_FACTORY_MOVE: {
                  guard: "isValidCommand",
                  actions: "applyGameCommand",
                  target: "#scythe.playing.routeState",
                },
                END_TURN: {
                  guard: "isValidCommand",
                  actions: "applyGameCommand",
                  target: "#scythe.playing.routeState",
                },
                HAND_OFF_OVERLAP: {
                  guard: "isValidCommand",
                  actions: "applyGameCommand",
                  target: "#scythe.playing.routeState",
                },
              },
            },
          },
        },
        overlappedTurn: {
          type: "parallel",
          states: {
            priorBottomRow: {
              initial: "finishing",
              states: {
                finishing: {
                  always: { guard: "isPriorBottomDone", target: "done" },
                },
                done: { type: "final" },
              },
            },
            nextPlayerTopRow: {
              initial: "active",
              states: {
                active: {},
              },
            },
          },
          on: {
            CHOOSE_SECTION: {
              guard: "isValidCommand",
              actions: "applyGameCommand",
              target: "#scythe.playing.routeState",
            },
            TOP_MOVE: {
              guard: "isValidCommand",
              actions: "applyGameCommand",
              target: "#scythe.playing.routeState",
            },
            TOP_BOLSTER: {
              guard: "isValidCommand",
              actions: "applyGameCommand",
              target: "#scythe.playing.routeState",
            },
            TOP_TRADE: {
              guard: "isValidCommand",
              actions: "applyGameCommand",
              target: "#scythe.playing.routeState",
            },
            TOP_PRODUCE: {
              guard: "isValidCommand",
              actions: "applyGameCommand",
              target: "#scythe.playing.routeState",
            },
            SKIP_TOP_ROW: {
              guard: "isValidCommand",
              actions: "applyGameCommand",
              target: "#scythe.playing.routeState",
            },
            BOTTOM_UPGRADE: {
              guard: "isValidCommand",
              actions: "applyGameCommand",
              target: "#scythe.playing.routeState",
            },
            BOTTOM_DEPLOY: {
              guard: "isValidCommand",
              actions: "applyGameCommand",
              target: "#scythe.playing.routeState",
            },
            BOTTOM_BUILD: {
              guard: "isValidCommand",
              actions: "applyGameCommand",
              target: "#scythe.playing.routeState",
            },
            BOTTOM_ENLIST: {
              guard: "isValidCommand",
              actions: "applyGameCommand",
              target: "#scythe.playing.routeState",
            },
            BOTTOM_REWARDS_ONLY: {
              guard: "isValidCommand",
              actions: "applyGameCommand",
              target: "#scythe.playing.routeState",
            },
            END_TURN: {
              guard: "isValidCommand",
              actions: "applyGameCommand",
              target: "#scythe.playing.routeState",
            },
          },
        },
      },
    },
    gameOver: {
      type: "final",
    },
  },
});

export function runMachineCommand(
  state: CanonicalGameState,
  command: ScytheCommand,
) {
  const actor = createActor(scytheMachine, {
    input: { initialGame: state },
  });
  actor.start();
  const beforeSeq = actor.getSnapshot().context.game.seq;
  if (!actor.getSnapshot().can(command)) {
    actor.stop();
    // Call applyCommand directly to surface exact validation reason
    return applyCommand(state, command);
  }
  actor.send(command);
  const snap = actor.getSnapshot();
  actor.stop();
  if (snap.context.game.seq === beforeSeq) {
    return applyCommand(state, command);
  }
  return {
    nextState: snap.context.game,
    deltas: snap.context.lastDeltas,
    undoBarrier: snap.context.lastUndoBarrier,
  };
}
