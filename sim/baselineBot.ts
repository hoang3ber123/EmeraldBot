import { Generations, Move } from "@smogon/calc";
import type { BattleObservation, BotAction } from "../src/types.js";

const gen3 = Generations.get(3);

export class BaselineEmeraldBot {
  private rng: () => number;

  constructor(rng: () => number = Math.random) {
    this.rng = rng;
  }

  public decideAction(obs: BattleObservation): BotAction {
    if (obs.forceSwitch) {
      for (let i = 0; i < obs.botSide.party.length; i++) {
        const mon = obs.botSide.party[i];
        if (mon && !mon.fainted && !mon.isActive) {
          return {
            type: "SWITCH",
            partyIndex: i as 0 | 1 | 2 | 3 | 4 | 5,
            species: mon.species,
          };
        }
      }
      return {
        type: "SWITCH",
        partyIndex: 0,
        species: obs.botSide.party[0]?.species ?? "Unknown",
      };
    }

    const botActive = obs.botSide.active;
    const playerActive = obs.playerSide.active;
    if (!botActive || !playerActive) {
      return { type: "MOVE", moveIndex: 0, moveName: "Struggle" };
    }

    const moves = botActive.moves ?? [];
    let bestIndex: 0 | 1 | 2 | 3 = 0;
    let bestName = moves[0]?.name ?? "Struggle";
    let bestScore = -Infinity;

    for (let i = 0; i < Math.min(4, moves.length); i++) {
      const slot = moves[i];
      if (!slot || slot.pp <= 0 || slot.disabled) continue;

      const m = new Move(gen3, slot.name);
      const bp = m.bp || 0;
      const stab = botActive.types.includes(m.type) ? 1.5 : 1.0;
      const score = bp * stab + this.rng() * 45;
      if (score > bestScore) {
        bestScore = score;
        bestIndex = i as 0 | 1 | 2 | 3;
        bestName = slot.name;
      }
    }

    return {
      type: "MOVE",
      moveIndex: bestIndex,
      moveName: bestName,
    };
  }
}
