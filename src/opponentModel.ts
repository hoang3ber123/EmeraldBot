import { Generations, Move } from "@smogon/calc";
import type { BattleObservation } from "./types.js";

const gen3 = Generations.get(3);

function isStatusMove(moveName: string): boolean {
  try {
    return new Move(gen3, moveName).category === "Status";
  } catch {
    return false;
  }
}

export interface OpponentBehaviorStats {
  switchRateOnBadMatchup: number;
  switchRateOverall: number;
  setupOrStatusRate: number;
  attackPreference: number;
  observedTurns: number;
  observedBadMatchups: number;
}

interface BetaCounter {
  alpha: number;
  beta: number;
}

const SETUP_STATUS_HINTS = new Set([
  "Swords Dance",
  "Dragon Dance",
  "Calm Mind",
  "Bulk Up",
  "Curse",
  "Agility",
  "Belly Drum",
  "Spikes",
  "Toxic",
  "Thunder Wave",
  "Will-O-Wisp",
  "Sleep Powder",
  "Spore",
  "Hypnosis",
  "Yawn",
  "Confuse Ray",
  "Supersonic",
  "Swagger",
  "Growl",
  "Leer",
  "Screech",
  "Reflect",
  "Light Screen",
  "Recover",
  "Softboiled",
  "Milk Drink",
  "Slack Off",
  "Synthesis",
  "Rest",
  "Protect",
  "Substitute",
  "Leech Seed",
]);

function betaMean(c: BetaCounter): number {
  return c.alpha / (c.alpha + c.beta);
}

/**
 * Tracks public, already-executed opponent tendencies using Beta-smoothed priors.
 * Strictly obeys Zero Input Reading: only inspects past turns and public recentEvents.
 */
export class OpponentBehaviorModel {
  // Pseudocounts ~3.5-4.0 so the first 2 turns stay close to priors
  private switchOnBad: BetaCounter = { alpha: 0.8, beta: 2.7 };
  private switchOverall: BetaCounter = { alpha: 0.6, beta: 3.4 };
  private setupOrStatus: BetaCounter = { alpha: 0.8, beta: 2.7 };
  private attackPref: BetaCounter = { alpha: 2.7, beta: 0.8 };

  private lastTurn = 0;
  private prevOppSpecies: string | null = null;
  private prevOppWasBadMatchup = false;
  private observedTurns = 0;
  private observedBadMatchups = 0;

  public reset(): void {
    this.switchOnBad = { alpha: 0.8, beta: 2.7 };
    this.switchOverall = { alpha: 0.6, beta: 3.4 };
    this.setupOrStatus = { alpha: 0.8, beta: 2.7 };
    this.attackPref = { alpha: 2.7, beta: 0.8 };
    this.lastTurn = 0;
    this.prevOppSpecies = null;
    this.prevOppWasBadMatchup = false;
    this.observedTurns = 0;
    this.observedBadMatchups = 0;
  }

  /**
   * Observes public battle state transitions from the previous completed turn.
   * Never reads current-turn player input.
   */
  public observePublicTurn(
    obs: BattleObservation,
    oppCurrentlyBadMatchup: boolean
  ): void {
    // Auto-reset on new battle
    if (obs.turn <= 1 && this.lastTurn > 1) {
      this.reset();
    } else if (obs.turn < this.lastTurn) {
      this.reset();
    }

    const oppActive = obs.playerSide.active;
    const oppSpecies = oppActive && !oppActive.fainted ? oppActive.species : null;

    if (obs.turn > this.lastTurn && this.lastTurn > 0 && !obs.forceSwitch) {
      this.observedTurns++;

      // Check if previous active opponent voluntarily switched out (still alive on bench)
      const prevFoeMon = this.prevOppSpecies
        ? obs.playerSide.party.find((m) => m.species === this.prevOppSpecies)
        : undefined;
      const prevFoeSurvived = prevFoeMon ? !prevFoeMon.fainted && prevFoeMon.hpPercent > 0 : true;
      const switchedOut =
        this.prevOppSpecies !== null &&
        oppSpecies !== null &&
        oppSpecies !== this.prevOppSpecies &&
        prevFoeSurvived;

      if (switchedOut) {
        this.switchOverall.alpha += 1;
        if (this.prevOppWasBadMatchup) {
          this.switchOnBad.alpha += 1;
          this.observedBadMatchups++;
        }
      } else {
        this.switchOverall.beta += 1;
        if (this.prevOppWasBadMatchup && prevFoeSurvived) {
          this.switchOnBad.beta += 1;
          this.observedBadMatchups++;
        }
      }

      // Inspect public recentEvents for move category tendencies
      for (const evt of obs.recentEvents) {
        const match = evt.match(/used\s+([A-Za-z0-9\- ]+)$/);
        if (!match) continue;
        const moveName = match[1].trim();
        const isNonAttack =
          SETUP_STATUS_HINTS.has(moveName) || isStatusMove(moveName);
        if (isNonAttack) {
          this.setupOrStatus.alpha += 1;
          this.attackPref.beta += 1;
        } else {
          this.attackPref.alpha += 1;
          this.setupOrStatus.beta += 1;
        }
      }
    }

    this.lastTurn = obs.turn;
    this.prevOppSpecies = oppSpecies;
    this.prevOppWasBadMatchup = oppCurrentlyBadMatchup;
  }

  public getStats(): OpponentBehaviorStats {
    return {
      switchRateOnBadMatchup: betaMean(this.switchOnBad),
      switchRateOverall: betaMean(this.switchOverall),
      setupOrStatusRate: betaMean(this.setupOrStatus),
      attackPreference: betaMean(this.attackPref),
      observedTurns: this.observedTurns,
      observedBadMatchups: this.observedBadMatchups,
    };
  }

  /**
   * Multiplier for opponent non-attacking (status/setup/recovery) move weights in Expectimax.
   */
  public getSetupOrStatusMultiplier(): number {
    const rate = betaMean(this.setupOrStatus);
    // Prior mean ~0.228 -> multiplier 1.0; shifts smoothly in [0.65, 1.65]
    return Math.max(0.65, Math.min(1.65, rate / 0.228));
  }

  /**
   * Multiplier for opponent attacking move weights in Expectimax.
   */
  public getAttackMultiplier(): number {
    const rate = betaMean(this.attackPref);
    // Prior mean ~0.771 -> multiplier 1.0; shifts smoothly in [0.75, 1.25]
    return Math.max(0.75, Math.min(1.25, rate / 0.771));
  }
}
