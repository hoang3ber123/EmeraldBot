import { Generations, Move, toID } from "@smogon/calc";
import { BeliefStateTracker } from "./beliefState.js";
import {
  getDeepSearchEnabled,
  getOpponentModelEnabled,
  getValueNetConfig,
  TIME_BUDGET_MS,
} from "./config.js";
import { OpponentBehaviorModel } from "./opponentModel.js";
import {
  calcGen3Damage,
  calcSpikesDamagePercent,
  evaluateBoardState,
  getEffectiveSpeed,
  isGen3PhysicalType,
  normalizeId,
  type DamageCalcResult,
} from "./gen3Evaluator.js";
import { filterObservation } from "./observationFilter.js";
import type {
  BattleObservation,
  BotAction,
  MoveSlot,
  PokemonState,
  WeatherType,
} from "./types.js";
import { evaluateWithValueNet } from "./valueNetwork.js";

const gen3 = Generations.get(3);

const PRIORITY_MOVES: Record<string, number> = {
  "Fake Out": 1,
  "Extreme Speed": 1,
  "Quick Attack": 1,
  "Mach Punch": 1,
};

const SETUP_MOVES = new Set([
  "Dragon Dance",
  "Swords Dance",
  "Calm Mind",
  "Bulk Up",
  "Curse",
  "Agility",
]);

const RECOVERY_MOVES = new Set([
  "Recover",
  "Soft-Boiled",
  "Softboiled",
  "Milk Drink",
  "Slack Off",
  "Synthesis",
  "Moonlight",
  "Morning Sun",
  "Rest",
]);

const SHEDINJA_SE_TYPES = new Set(["Fire", "Flying", "Rock", "Ghost", "Dark"]);
const SHEDINJA_STATUS_MOVES = new Set(["Toxic", "Will-O-Wisp", "Sandstorm"]);

interface StatDebuffSpec {
  stat: "atk" | "def" | "spe";
  stages: number;
}

const STAT_DEBUFF_MOVES: Record<string, StatDebuffSpec> = {
  Growl: { stat: "atk", stages: 1 },
  Charm: { stat: "atk", stages: 2 },
  "Feather Dance": { stat: "atk", stages: 2 },
  Tickle: { stat: "atk", stages: 1 },
  Leer: { stat: "def", stages: 1 },
  "Tail Whip": { stat: "def", stages: 1 },
  Screech: { stat: "def", stages: 2 },
  "String Shot": { stat: "spe", stages: 1 },
  "Scary Face": { stat: "spe", stages: 2 },
  "Cotton Spore": { stat: "spe", stages: 2 },
};

const ALL_STAT_DROP_IMMUNE_ABILITIES = new Set(["clearbody", "whitesmoke"]);

interface TurnHistoryEntry {
  turn: number;
  action: BotAction;
  activeSpecies: string;
}

interface ScoredAction {
  action: BotAction;
  score: number;
}

interface OpponentMoveOption {
  name: string;
  weight: number;
}

interface SearchContext {
  dmgCache: Map<string, DamageCalcResult>;
  transposition: Map<string, number>;
  startTime: number;
  softCutoffMs: number;
}

const MOVE_ACCURACY: Record<string, number> = {
  "Hydro Pump": 80,
  Thunder: 70,
  "Fire Blast": 85,
  Blizzard: 70,
  "Rock Slide": 90,
  "Meteor Mash": 85,
  "Steel Wing": 90,
  "Sleep Powder": 75,
  "Will-O-Wisp": 75,
  Toxic: 85,
  Hypnosis: 60,
  Supersonic: 55,
  Screech: 85,
  "Dynamic Punch": 50,
  "Cross Chop": 80,
  Megahorn: 85,
  "Dragon Rush": 75,
  "Giga Impact": 90,
  "Hyper Beam": 90,
};

function getMoveData(moveName: string): { accuracy: number; type: string; category: string } {
  const m = new Move(gen3, moveName);
  const acc = MOVE_ACCURACY[moveName] ?? 100;
  return {
    accuracy: acc,
    type: m.type,
    category: m.category,
  };
}

function getEffectiveSpeedWithWeather(mon: PokemonState, weather: WeatherType): number {
  let speed = getEffectiveSpeed(mon);
  const ab = normalizeId(mon.ability);
  if (weather === "Rain" && ab === "swiftswim") {
    speed *= 2;
  } else if (weather === "Sun" && ab === "chlorophyll") {
    speed *= 2;
  }
  return speed;
}

function getValidMoves(mon: PokemonState): { slot: MoveSlot; index: 0 | 1 | 2 | 3 }[] {
  const moves = mon.moves ?? [];
  const valid: { slot: MoveSlot; index: 0 | 1 | 2 | 3 }[] = [];
  for (let i = 0; i < Math.min(4, moves.length); i++) {
    const slot = moves[i];
    if (slot && slot.pp > 0 && !slot.disabled) {
      valid.push({ slot, index: i as 0 | 1 | 2 | 3 });
    }
  }
  return valid;
}

function getValidSwitches(
  obs: BattleObservation
): { mon: PokemonState; index: 0 | 1 | 2 | 3 | 4 | 5 }[] {
  const valid: { mon: PokemonState; index: 0 | 1 | 2 | 3 | 4 | 5 }[] = [];
  for (let i = 0; i < Math.min(6, obs.botSide.party.length); i++) {
    const mon = obs.botSide.party[i];
    if (mon && !mon.fainted && !mon.isActive) {
      valid.push({ mon, index: i as 0 | 1 | 2 | 3 | 4 | 5 });
    }
  }
  return valid;
}

export class MasterBattleAgent {
  private beliefTracker: BeliefStateTracker;
  private opponentModel = new OpponentBehaviorModel();
  private history: TurnHistoryEntry[] = [];
  private tieBreakerTriggers = 0;
  private lastDepthReached = 1;

  constructor(priorsPath?: string) {
    this.beliefTracker = new BeliefStateTracker(priorsPath);
  }

  public getOpponentModel(): OpponentBehaviorModel {
    return this.opponentModel;
  }

  public getLastDepthReached(): number {
    return this.lastDepthReached;
  }

  public getBeliefTracker(): BeliefStateTracker {
    return this.beliefTracker;
  }

  public getTieBreakerTriggers(): number {
    return this.tieBreakerTriggers;
  }

  public decideAction(
    rawObs: BattleObservation,
    options: { deterministic?: boolean } = {}
  ): BotAction {
    const startTime = performance.now();
    const hardCutoffMs = TIME_BUDGET_MS - 8; // ~62ms safety cutoff

    const obs = filterObservation(rawObs, rawObs.mode);

    if (obs.mode === "BLIND" && obs.playerSide.active) {
      const botSpeed = obs.botSide.active
        ? getEffectiveSpeedWithWeather(obs.botSide.active, obs.weather)
        : undefined;
      this.beliefTracker.updateFromEvents(
        obs.playerSide.active.species,
        obs.recentEvents,
        botSpeed
      );
    }

    if (getOpponentModelEnabled()) {
      let oppBadMatchup = false;
      if (obs.botSide.active && obs.playerSide.active && !obs.botSide.active.fainted && !obs.playerSide.active.fainted) {
        for (const m of getValidMoves(obs.botSide.active)) {
          if (m.slot.name === "Explosion" || m.slot.name === "Self-Destruct") continue;
          const d = calcGen3Damage(obs.botSide.active, obs.playerSide.active, m.slot.name, {
            weather: obs.weather,
          });
          if (d.maxPercent >= 45) {
            oppBadMatchup = true;
            break;
          }
        }
      }
      this.opponentModel.observePublicTurn(obs, oppBadMatchup);
    }

    // Forced switch handling
    if (obs.forceSwitch) {
      const switchAction = this.handleForcedSwitch(obs);
      this.recordHistory(obs.turn, switchAction, obs.botSide.active?.species ?? "");
      return switchAction;
    }

    const botActive = obs.botSide.active;
    const playerActive = obs.playerSide.active;

    if (!botActive || !playerActive) {
      const fallback: BotAction = { type: "MOVE", moveIndex: 0, moveName: "Struggle" };
      this.recordHistory(obs.turn, fallback, botActive?.species ?? "");
      return fallback;
    }

    const validMoves = getValidMoves(botActive);
    const validSwitches = getValidSwitches(obs);

    // Tier 1: Deterministic Kill & Speed Check
    const tier1Action = this.checkTier1Kill(obs, botActive, playerActive, validMoves);
    if (tier1Action) {
      this.recordHistory(obs.turn, tier1Action, botActive.species);
      return tier1Action;
    }

    // Tier 2: Anti-Cheese (Shedinja), Setup & Recovery
    const tier2Action = this.checkTier2Tactics(
      obs,
      botActive,
      playerActive,
      validMoves,
      validSwitches
    );
    if (tier2Action) {
      this.recordHistory(obs.turn, tier2Action, botActive.species);
      return tier2Action;
    }

    // Tier 3 & 4: Bounded Expectimax with Iterative Deepening + Anti-Switch-Loop + Tie-Breaker + Mixed Strategy
    const scoredActions = this.runBoundedExpectimax(
      obs,
      botActive,
      playerActive,
      validMoves,
      validSwitches,
      startTime,
      hardCutoffMs
    );

    const tieBrokenActions = this.applyValueNetTieBreaker(
      obs,
      botActive,
      playerActive,
      scoredActions
    );

    const chosen = this.selectWithTier4(tieBrokenActions, options.deterministic ?? false);
    this.recordHistory(obs.turn, chosen, botActive.species);
    return chosen;
  }

  private recordHistory(turn: number, action: BotAction, activeSpecies: string): void {
    this.history.push({ turn, action, activeSpecies });
    if (this.history.length > 3) {
      this.history.shift();
    }
  }

  private handleForcedSwitch(obs: BattleObservation): BotAction {
    const validSwitches = getValidSwitches(obs);
    if (validSwitches.length === 0) {
      return { type: "SWITCH", partyIndex: 0, species: obs.botSide.party[0]?.species ?? "Unknown" };
    }

    const playerActive = obs.playerSide.active;
    let bestSwitch = validSwitches[0];
    let bestScore = -Infinity;

    for (const sw of validSwitches) {
      const spikesDmg = calcSpikesDamagePercent(sw.mon, obs.botSide.spikesLayers);
      const hpAfterSpikes = sw.mon.hpPercent - spikesDmg;

      let score = hpAfterSpikes;
      if (hpAfterSpikes <= 0) {
        score -= 1000; // Avoid dying immediately to Spikes unless no other choice
      }

      if (playerActive && !playerActive.fainted) {
        const oppThreat = this.getMaxOpponentDamagePercent(
          playerActive,
          sw.mon,
          obs.weather
        );
        score -= oppThreat * 0.8;

        const botMoves = getValidMoves(sw.mon);
        let bestOffense = 0;
        for (const m of botMoves) {
          const dmg = calcGen3Damage(sw.mon, playerActive, m.slot.name, {
            weather: obs.weather,
          });
          if (dmg.maxPercent > bestOffense) bestOffense = dmg.maxPercent;
        }
        score += bestOffense * 0.5;
      }

      if (score > bestScore) {
        bestScore = score;
        bestSwitch = sw;
      }
    }

    return {
      type: "SWITCH",
      partyIndex: bestSwitch.index,
      species: bestSwitch.mon.species,
    };
  }

  private checkTier1Kill(
    obs: BattleObservation,
    botActive: PokemonState,
    playerActive: PokemonState,
    validMoves: { slot: MoveSlot; index: 0 | 1 | 2 | 3 }[]
  ): BotAction | null {
    const botSpeed = getEffectiveSpeedWithWeather(botActive, obs.weather);
    const playerSpeed = getEffectiveSpeedWithWeather(playerActive, obs.weather);

    let bestKillMove: { slot: MoveSlot; index: 0 | 1 | 2 | 3; accuracy: number } | null = null;

    for (const m of validMoves) {
      if (m.slot.name === "Explosion" || m.slot.name === "Self-Destruct") continue;
      const priority = PRIORITY_MOVES[m.slot.name] ?? 0;
      const movesFirst = priority > 0 || botSpeed > playerSpeed;
      if (!movesFirst) continue;

      const dmg = calcGen3Damage(botActive, playerActive, m.slot.name, {
        weather: obs.weather,
        isReflect: obs.playerSide.reflectTurns > 0,
        isLightScreen: obs.playerSide.lightScreenTurns > 0,
      });

      if (dmg.guaranteedKO) {
        const { accuracy } = getMoveData(m.slot.name);
        if (!bestKillMove || accuracy > bestKillMove.accuracy) {
          bestKillMove = { ...m, accuracy };
        }
      }
    }

    if (bestKillMove) {
      return {
        type: "MOVE",
        moveIndex: bestKillMove.index,
        moveName: bestKillMove.slot.name,
      };
    }

    return null;
  }

  private checkTier2Tactics(
    obs: BattleObservation,
    botActive: PokemonState,
    playerActive: PokemonState,
    validMoves: { slot: MoveSlot; index: 0 | 1 | 2 | 3 }[],
    validSwitches: { mon: PokemonState; index: 0 | 1 | 2 | 3 | 4 | 5 }[]
  ): BotAction | null {
    // Anti-Cheese: Shedinja / Wonder Guard
    if (playerActive.species === "Shedinja" || normalizeId(playerActive.ability) === "wonderguard") {
      for (const m of validMoves) {
        const moveInfo = getMoveData(m.slot.name);
        if (
          SHEDINJA_SE_TYPES.has(moveInfo.type) && moveInfo.category !== "Status"
        ) {
          return { type: "MOVE", moveIndex: m.index, moveName: m.slot.name };
        }
        if (SHEDINJA_STATUS_MOVES.has(m.slot.name)) {
          return { type: "MOVE", moveIndex: m.index, moveName: m.slot.name };
        }
      }

      // No move on active Pokemon can hit Shedinja -> switch to one that can
      for (const sw of validSwitches) {
        const spikesDmg = calcSpikesDamagePercent(sw.mon, obs.botSide.spikesLayers);
        if (sw.mon.hpPercent - spikesDmg <= 0) continue;
        for (const m of getValidMoves(sw.mon)) {
          const info = getMoveData(m.slot.name);
          if (
            (SHEDINJA_SE_TYPES.has(info.type) && info.category !== "Status") ||
            SHEDINJA_STATUS_MOVES.has(m.slot.name)
          ) {
            return { type: "SWITCH", partyIndex: sw.index, species: sw.mon.species };
          }
        }
      }
    }

    const oppMaxDmg = this.getMaxOpponentDamagePercent(
      playerActive,
      botActive,
      obs.weather
    );

    // Recovery check with Anti-Recovery-Loop
    if (botActive.hpPercent < 55) {
      const recoveryMove = validMoves.find((m) => RECOVERY_MOVES.has(m.slot.name));
      if (recoveryMove) {
        const botSpeed = getEffectiveSpeedWithWeather(botActive, obs.weather);
        const playerSpeed = getEffectiveSpeedWithWeather(playerActive, obs.weather);
        const survivesBeforeHeal =
          botSpeed > playerSpeed || oppMaxDmg < botActive.hpPercent;
        const isStallingWithPassive =
          playerActive.status === "tox" ||
          playerActive.status === "psn" ||
          obs.weather === "Sand";

        const isUsefulHeal = oppMaxDmg < 50 || isStallingWithPassive;
        if (survivesBeforeHeal && isUsefulHeal) {
          return {
            type: "MOVE",
            moveIndex: recoveryMove.index,
            moveName: recoveryMove.slot.name,
          };
        }
      }
    }

    // Setup check (skip if bot already has a guaranteed KO this turn)
    let hasGuaranteedKO = false;
    for (const m of validMoves) {
      if (m.slot.name === "Explosion" || m.slot.name === "Self-Destruct") continue;
      const d = calcGen3Damage(botActive, playerActive, m.slot.name, {
        weather: obs.weather,
        isReflect: obs.playerSide.reflectTurns > 0,
        isLightScreen: obs.playerSide.lightScreenTurns > 0,
      });
      if (d.minPercent >= playerActive.hpPercent) {
        hasGuaranteedKO = true;
        break;
      }
    }
    if (!hasGuaranteedKO && botActive.hpPercent >= 45 && oppMaxDmg < botActive.hpPercent) {
      const setupMove = validMoves.find((m) => SETUP_MOVES.has(m.slot.name));
      if (setupMove) {
        const botSpeed = getEffectiveSpeedWithWeather(botActive, obs.weather);
        const playerSpeed = getEffectiveSpeedWithWeather(playerActive, obs.weather);
        const boostsSpeed =
          setupMove.slot.name === "Dragon Dance" || setupMove.slot.name === "Agility";
        const boostsOffense =
          setupMove.slot.name === "Swords Dance" ||
          setupMove.slot.name === "Calm Mind" ||
          setupMove.slot.name === "Bulk Up" ||
          setupMove.slot.name === "Curse" ||
          setupMove.slot.name === "Dragon Dance";

        const flipsSpeed = boostsSpeed && botSpeed <= playerSpeed && botSpeed * 1.5 > playerSpeed;

        let turns2HKOToOHKO = false;
        if (boostsOffense) {
          for (const m of validMoves) {
            if (SETUP_MOVES.has(m.slot.name)) continue;
            const dmg = calcGen3Damage(botActive, playerActive, m.slot.name, {
              weather: obs.weather,
            });
            if (dmg.minPercent < playerActive.hpPercent && dmg.minPercent * 1.5 >= playerActive.hpPercent) {
              turns2HKOToOHKO = true;
              break;
            }
          }
        }

        if (flipsSpeed || turns2HKOToOHKO) {
          return {
            type: "MOVE",
            moveIndex: setupMove.index,
            moveName: setupMove.slot.name,
          };
        }
      }
    }

    return null;
  }

  private getOpponentMoveOptions(
    obs: BattleObservation,
    playerActive: PokemonState
  ): OpponentMoveOption[] {
    if (obs.mode === "OPEN" && playerActive.moves && playerActive.moves.length > 0) {
      const valid = playerActive.moves.filter((m) => m.pp > 0 && !m.disabled);
      const weight = valid.length > 0 ? 1 / valid.length : 1;
      return valid.map((m) => ({ name: m.name, weight }));
    }

    const belief = this.beliefTracker.initPokemon(playerActive.species);
    if (belief.knownMoves.length > 0) {
      const weight = 1 / belief.knownMoves.length;
      return belief.knownMoves.map((name) => ({ name, weight }));
    }

    if (belief.hypotheses.length > 0) {
      const moveWeights = new Map<string, number>();
      for (const hyp of belief.hypotheses) {
        for (const m of hyp.moves) {
          moveWeights.set(m, (moveWeights.get(m) ?? 0) + hyp.weight / hyp.moves.length);
        }
      }
      return Array.from(moveWeights.entries())
        .slice(0, 4)
        .map(([name, weight]) => ({ name, weight }));
    }

    return [{ name: "Tackle", weight: 1 }];
  }

  private getMaxOpponentDamagePercent(
    attacker: PokemonState,
    defender: PokemonState,
    weather: WeatherType
  ): number {
    let maxDmg = 0;
    const explicitMoves = (attacker.moves ?? [])
      .filter((m) => m.pp > 0 && !m.disabled)
      .map((m) => m.name);

    let moveNames: string[] = explicitMoves;
    if (moveNames.length === 0) {
      const belief = this.beliefTracker.initPokemon(attacker.species);
      if (belief.knownMoves.length > 0) {
        moveNames = belief.knownMoves;
      } else if (belief.hypotheses.length > 0) {
        moveNames = Array.from(
          new Set(belief.hypotheses.flatMap((h) => h.moves))
        ).slice(0, 4);
      }
    }

    for (const moveName of moveNames) {
      const dmg = calcGen3Damage(attacker, defender, moveName, { weather });
      if (dmg.maxPercent > maxDmg) maxDmg = dmg.maxPercent;
    }
    return maxDmg;
  }

  private runBoundedExpectimax(
    obs: BattleObservation,
    botActive: PokemonState,
    playerActive: PokemonState,
    validMoves: { slot: MoveSlot; index: 0 | 1 | 2 | 3 }[],
    validSwitches: { mon: PokemonState; index: 0 | 1 | 2 | 3 | 4 | 5 }[],
    startTime: number,
    hardCutoffMs: number
  ): ScoredAction[] {
    const oppMoves = this.getOpponentMoveOptions(obs, playerActive);
    const botAliveCount = obs.botSide.party.filter((p) => !p.fainted && p.hpPercent > 0).length;

    let botBestNonKODmg = 0;
    for (const m of validMoves) {
      if (m.slot.name === "Explosion" || m.slot.name === "Self-Destruct") continue;
      const d = calcGen3Damage(botActive, playerActive, m.slot.name, {
        weather: obs.weather,
        isReflect: obs.playerSide.reflectTurns > 0,
        isLightScreen: obs.playerSide.lightScreenTurns > 0,
      });
      const avg = (d.minPercent + d.maxPercent) / 2;
      if (avg > botBestNonKODmg) botBestNonKODmg = avg;
    }
    const benchEntry =
      botAliveCount >= 2
        ? this.evaluateBenchCleanEntry(obs, playerActive)
        : { bestBench: null as PokemonState | null, oppBestOnBench: 0, benchWins1v1: false };

    const candidateActions: BotAction[] = [
      ...validMoves.map((m) => ({
        type: "MOVE" as const,
        moveIndex: m.index,
        moveName: m.slot.name,
      })),
      ...validSwitches.map((sw) => ({
        type: "SWITCH" as const,
        partyIndex: sw.index,
        species: sw.mon.species,
      })),
    ];

    if (candidateActions.length === 0) {
      return [{ action: { type: "MOVE", moveIndex: 0, moveName: "Struggle" }, score: 0 }];
    }

    let scored: ScoredAction[] = candidateActions.map((action) => ({
      action,
      score: 0,
    }));

    const leafCache = new Map<string, number>();

    if (!getDeepSearchEnabled()) {
      // v1-stable Iterative Deepening
      for (let depth = 1; depth <= 3; depth++) {
        if (performance.now() - startTime >= hardCutoffMs) {
          break;
        }

        const nextScored: ScoredAction[] = [];
        for (const item of scored) {
          if (performance.now() - startTime >= hardCutoffMs) {
            return scored.sort((a, b) => b.score - a.score);
          }

          const score = this.evaluateAction(
            obs,
            botActive,
            playerActive,
            item.action,
            oppMoves,
            depth,
            botBestNonKODmg,
            benchEntry,
            leafCache
          );
          nextScored.push({ action: item.action, score });
        }

        scored = nextScored.sort((a, b) => b.score - a.score);
        if (depth === 1 && scored.length > 4) {
          scored = scored.slice(0, 4);
        }
      }

      return scored.sort((a, b) => b.score - a.score);
    }

    // v2 Deepening Search: Depth 1 -> 2 -> 3 -> 4 + Quiescence + Transposition + Move Ordering
    const ctx: SearchContext = {
      dmgCache: new Map<string, DamageCalcResult>(),
      transposition: new Map<string, number>(),
      startTime,
      softCutoffMs: Math.min(48, hardCutoffMs),
    };

    // Depth 1: score all candidates and establish move ordering
    const depth1Scored: ScoredAction[] = [];
    for (const item of scored) {
      const s = this.evaluateAction(
        obs,
        botActive,
        playerActive,
        item.action,
        oppMoves,
        1,
        botBestNonKODmg,
        benchEntry,
        leafCache
      );
      depth1Scored.push({ action: item.action, score: s });
      if (performance.now() - startTime >= ctx.softCutoffMs) {
        break;
      }
    }

    if (depth1Scored.length === 0) {
      return scored;
    }

    this.lastDepthReached = 1;
    let bestCompleted = depth1Scored.sort((a, b) => b.score - a.score);

    // Deeper plies (depth 2 -> 3 -> 4) with progressive pruning & anytime bestCompleted fallback
    for (let depth = 2; depth <= 4; depth++) {
      if (performance.now() - startTime >= ctx.softCutoffMs) {
        break;
      }

      const topK = depth === 2 ? Math.min(5, bestCompleted.length) : Math.min(3, bestCompleted.length);
      const candidates = bestCompleted.slice(0, topK);
      const nextScored: ScoredAction[] = [];
      let aborted = false;

      for (const item of candidates) {
        if (performance.now() - startTime >= ctx.softCutoffMs) {
          aborted = true;
          break;
        }
        const deepScore = this.evaluateActionDeep(
          obs,
          botActive,
          playerActive,
          item.action,
          oppMoves,
          depth,
          botBestNonKODmg,
          benchEntry,
          ctx
        );
        nextScored.push({ action: item.action, score: deepScore });
      }

      if (!aborted && nextScored.length === candidates.length) {
        const tail = bestCompleted.slice(topK);
        bestCompleted = [...nextScored.sort((a, b) => b.score - a.score), ...tail];
        this.lastDepthReached = depth;
      } else {
        break;
      }
    }

    return bestCompleted;
  }

  private getCachedDamage(
    ctx: SearchContext,
    attacker: PokemonState,
    defender: PokemonState,
    moveName: string,
    weather: WeatherType,
    isReflect: boolean,
    isLightScreen: boolean
  ): DamageCalcResult {
    const key = `${attacker.species}:${attacker.level}:${attacker.status}:${attacker.boosts.atk},${attacker.boosts.spa},${attacker.boosts.spe}|${defender.species}:${defender.level}:${defender.hpPercent}:${defender.status}:${defender.boosts.def},${defender.boosts.spd}|${moveName}|${weather}|${isReflect ? 1 : 0}${isLightScreen ? 1 : 0}`;
    const hit = ctx.dmgCache.get(key);
    if (hit) return hit;
    const res = calcGen3Damage(attacker, defender, moveName, {
      weather,
      isReflect,
      isLightScreen,
    });
    ctx.dmgCache.set(key, res);
    return res;
  }

  private applyEndOfTurnEffects(
    mon: PokemonState,
    weather: WeatherType
  ): { hpPercent: number; sitrusConsumed: boolean } {
    if (mon.fainted || mon.hpPercent <= 0) return { hpPercent: 0, sitrusConsumed: false };
    let hp = mon.hpPercent;
    let sitrusConsumed = false;

    if (mon.item === "Sitrus Berry" && hp <= 50) {
      const healPct = mon.maxHp && mon.maxHp > 0 ? Math.max(1, Math.round((30 / mon.maxHp) * 100)) : 25;
      hp = Math.min(100, hp + healPct);
      sitrusConsumed = true;
    }
    if (mon.item === "Leftovers" && hp < 100) {
      hp = Math.min(100, hp + 6);
    }
    if (mon.status === "brn" || mon.status === "psn" || mon.status === "tox") {
      hp = Math.max(0, hp - 12);
    }
    if (
      weather === "Sand" &&
      !mon.types.includes("Rock") &&
      !mon.types.includes("Ground") &&
      !mon.types.includes("Steel")
    ) {
      hp = Math.max(0, hp - 6);
    } else if (weather === "Hail" && !mon.types.includes("Ice")) {
      hp = Math.max(0, hp - 6);
    }
    return { hpPercent: hp, sitrusConsumed };
  }

  private pickReplacementMon(
    party: PokemonState[],
    spikesLayers: number
  ): { index: number; hpAfterSpikes: number } | null {
    let bestIdx = -1;
    let bestHp = -1;
    for (let i = 0; i < party.length; i++) {
      const m = party[i];
      if (!m || m.fainted || m.hpPercent <= 0 || m.isActive) continue;
      const spikesDmg = calcSpikesDamagePercent(m, spikesLayers);
      const hpAfter = m.hpPercent - spikesDmg;
      if (hpAfter > bestHp) {
        bestHp = hpAfter;
        bestIdx = i;
      }
    }
    if (bestIdx === -1 || bestHp <= 0) return null;
    return { index: bestIdx, hpAfterSpikes: bestHp };
  }

  private evaluateActionDeep(
    obs: BattleObservation,
    botActive: PokemonState,
    playerActive: PokemonState,
    action: BotAction,
    oppMoves: OpponentMoveOption[],
    depth: number,
    botBestNonKODmg: number,
    benchEntry: { bestBench: PokemonState | null; oppBestOnBench: number; benchWins1v1: boolean },
    ctx: SearchContext
  ): number {
    const baseScore = this.evaluateAction(
      obs,
      botActive,
      playerActive,
      action,
      oppMoves,
      1,
      botBestNonKODmg,
      benchEntry
    );

    if (depth <= 1 || performance.now() - ctx.startTime >= ctx.softCutoffMs) {
      return baseScore;
    }

    // Rank opponent replies against the defender actually facing them (targetMon for SWITCH, botActive for MOVE)
    const oppTarget =
      action.type === "SWITCH"
        ? (obs.botSide.party[action.partyIndex] ?? botActive)
        : botActive;
    const useOppModel = getOpponentModelEnabled();
    const setupMult = useOppModel ? this.opponentModel.getSetupOrStatusMultiplier() : 1;
    const atkMult = useOppModel ? this.opponentModel.getAttackMultiplier() : 1;
    const rankedOppWithThreat = oppMoves
      .map((m) => {
        const dmg = this.getCachedDamage(
          ctx,
          playerActive,
          oppTarget,
          m.name,
          obs.weather,
          obs.botSide.reflectTurns > 0,
          obs.botSide.lightScreenTurns > 0
        ).maxPercent;
        const catMult = getMoveData(m.name).category === "Status" ? setupMult : atkMult;
        return { move: m, dmg, effWeight: m.weight * (10 + dmg) * catMult };
      })
      .sort((a, b) => b.dmg - a.dmg)
      .slice(0, 3);
    const weightSum = rankedOppWithThreat.reduce((s, o) => s + o.effWeight, 0) || 1;

    let futureDeltaExpected = 0;
    const gamma = 0.35;

    for (const item of rankedOppWithThreat) {
      if (performance.now() - ctx.startTime >= ctx.softCutoffMs) {
        return baseScore;
      }

      const nextObs = this.simulateTurnTransition(obs, botActive, playerActive, action, item.move.name, ctx);
      if (!nextObs) continue;

      const turn1Board = evaluateBoardState(nextObs) * 0.25;
      const futureBoard = this.expandSearchState(nextObs, depth - 1, ctx);
      futureDeltaExpected += (item.effWeight / weightSum) * (futureBoard - turn1Board);
    }

    return baseScore + gamma * futureDeltaExpected;
  }

  private simulateTurnTransition(
    obs: BattleObservation,
    botActive: PokemonState,
    playerActive: PokemonState,
    botAction: BotAction,
    oppMoveName: string,
    ctx: SearchContext
  ): BattleObservation | null {
    let curBot = botActive;
    let botHp = botActive.hpPercent;
    let plHp = playerActive.hpPercent;
    let switchIdx: number | null = null;

    if (botAction.type === "SWITCH") {
      switchIdx = botAction.partyIndex;
      const target = obs.botSide.party[switchIdx];
      if (!target || target.fainted || target.hpPercent <= 0) return null;
      const spikesDmg = calcSpikesDamagePercent(target, obs.botSide.spikesLayers);
      curBot = target;
      const oppDmg = this.getCachedDamage(
        ctx,
        playerActive,
        target,
        oppMoveName,
        obs.weather,
        obs.botSide.reflectTurns > 0,
        obs.botSide.lightScreenTurns > 0
      );
      botHp = Math.max(0, target.hpPercent - spikesDmg - (oppDmg.minPercent + oppDmg.maxPercent) / 2);
    } else {
      const botDmg = this.getCachedDamage(
        ctx,
        botActive,
        playerActive,
        botAction.moveName,
        obs.weather,
        obs.playerSide.reflectTurns > 0,
        obs.playerSide.lightScreenTurns > 0
      );
      const botAvg = (botDmg.minPercent + botDmg.maxPercent) / 2;
      const oppDmg = this.getCachedDamage(
        ctx,
        playerActive,
        botActive,
        oppMoveName,
        obs.weather,
        obs.botSide.reflectTurns > 0,
        obs.botSide.lightScreenTurns > 0
      );
      const oppAvg = (oppDmg.minPercent + oppDmg.maxPercent) / 2;
      const botSpd = getEffectiveSpeedWithWeather(botActive, obs.weather);
      const plSpd = getEffectiveSpeedWithWeather(playerActive, obs.weather);
      const botPri = PRIORITY_MOVES[botAction.moveName] ?? 0;
      const oppPri = PRIORITY_MOVES[oppMoveName] ?? 0;
      const botFirst = botPri !== oppPri ? botPri > oppPri : botSpd >= plSpd;
      const isSelfKO = botAction.moveName === "Explosion" || botAction.moveName === "Self-Destruct";

      if (botFirst) {
        plHp = Math.max(0, playerActive.hpPercent - botAvg);
        botHp = isSelfKO ? 0 : plHp <= 0 ? botActive.hpPercent : Math.max(0, botActive.hpPercent - oppAvg);
      } else {
        botHp = Math.max(0, botActive.hpPercent - oppAvg);
        if (botHp > 0) {
          plHp = Math.max(0, playerActive.hpPercent - botAvg);
          if (isSelfKO) botHp = 0;
        }
      }
    }

    const baseNext = this.buildLeafObservation(obs, botAction, botHp, plHp, switchIdx);
    // Apply End-of-Turn passive effects (Leftovers, Sitrus Berry, Burn/Poison, Sand/Hail)
    const botEot = baseNext.botSide.active
      ? this.applyEndOfTurnEffects(baseNext.botSide.active, obs.weather)
      : null;
    const updatedBotActive =
      baseNext.botSide.active && botEot
        ? {
            ...baseNext.botSide.active,
            hpPercent: botEot.hpPercent,
            item: botEot.sitrusConsumed ? null : baseNext.botSide.active.item,
          }
        : null;
    if (updatedBotActive && updatedBotActive.hpPercent <= 0) updatedBotActive.fainted = true;

    const plEot = baseNext.playerSide.active
      ? this.applyEndOfTurnEffects(baseNext.playerSide.active, obs.weather)
      : null;
    const updatedPlActive =
      baseNext.playerSide.active && plEot
        ? {
            ...baseNext.playerSide.active,
            hpPercent: plEot.hpPercent,
            item: plEot.sitrusConsumed ? null : baseNext.playerSide.active.item,
          }
        : null;
    if (updatedPlActive && updatedPlActive.hpPercent <= 0) updatedPlActive.fainted = true;

    let botParty = baseNext.botSide.party.map((m) =>
      m.isActive && updatedBotActive ? updatedBotActive : m
    );
    let plParty = baseNext.playerSide.party.map((m) =>
      m.isActive && updatedPlActive ? updatedPlActive : m
    );

    let nextBotActive = updatedBotActive;
    if (!nextBotActive || nextBotActive.fainted || nextBotActive.hpPercent <= 0) {
      const rep = this.pickReplacementMon(botParty, baseNext.botSide.spikesLayers);
      if (rep) {
        botParty = botParty.map((m, idx) =>
          idx === rep.index
            ? { ...m, hpPercent: rep.hpAfterSpikes, fainted: false, isActive: true }
            : m.isActive
              ? { ...m, isActive: false }
              : m
        );
        nextBotActive = botParty[rep.index];
      }
    }

    let nextPlActive = updatedPlActive;
    if (!nextPlActive || nextPlActive.fainted || nextPlActive.hpPercent <= 0) {
      const rep = this.pickReplacementMon(plParty, baseNext.playerSide.spikesLayers);
      if (rep) {
        plParty = plParty.map((m, idx) =>
          idx === rep.index
            ? { ...m, hpPercent: rep.hpAfterSpikes, fainted: false, isActive: true }
            : m.isActive
              ? { ...m, isActive: false }
              : m
        );
        nextPlActive = plParty[rep.index];
      }
    }

    return {
      ...baseNext,
      turn: obs.turn + 1,
      botSide: { ...baseNext.botSide, active: nextBotActive, party: botParty },
      playerSide: { ...baseNext.playerSide, active: nextPlActive, party: plParty },
    };
  }

  private expandSearchState(
    obs: BattleObservation,
    remainingDepth: number,
    ctx: SearchContext
  ): number {
    const botA = obs.botSide.active;
    const plA = obs.playerSide.active;
    if (!botA || !plA || botA.fainted || plA.fainted || botA.hpPercent <= 0 || plA.hpPercent <= 0) {
      return evaluateBoardState(obs) * 0.25;
    }

    const botAlive = obs.botSide.party.filter((m) => !m.fainted && m.hpPercent > 0).length;
    const plAlive = obs.playerSide.party.filter((m) => !m.fainted && m.hpPercent > 0).length;
    const botSumHp = Math.round(obs.botSide.party.reduce((s, m) => s + (m.fainted ? 0 : m.hpPercent), 0));
    const plSumHp = Math.round(obs.playerSide.party.reduce((s, m) => s + (m.fainted ? 0 : m.hpPercent), 0));

    const ttKey = `${remainingDepth}|${obs.weather}|${obs.botSide.spikesLayers},${obs.playerSide.spikesLayers}|${botAlive}:${botSumHp}|${plAlive}:${plSumHp}|${botA.species}:${Math.round(botA.hpPercent)}:${botA.status}:${botA.boosts.atk},${botA.boosts.def},${botA.boosts.spa},${botA.boosts.spd},${botA.boosts.spe}|${plA.species}:${Math.round(plA.hpPercent)}:${plA.status}:${plA.boosts.atk},${plA.boosts.def},${plA.boosts.spa},${plA.boosts.spd},${plA.boosts.spe}`;
    const ttHit = ctx.transposition.get(ttKey);
    if (ttHit !== undefined) return ttHit;

    if (remainingDepth <= 0) {
      const leafVal = evaluateBoardState(obs) * 0.25;
      ctx.transposition.set(ttKey, leafVal);
      return leafVal;
    }

    if (performance.now() - ctx.startTime >= ctx.softCutoffMs) {
      return evaluateBoardState(obs) * 0.25;
    }

    const oppHasBoosts = plA.boosts.atk > 0 || plA.boosts.spa > 0 || plA.boosts.spe > 0;
    const isEndgameSelfKO = obs.mode === "OPEN" && botAlive >= 2 && plAlive === 1;
    const validMoves = getValidMoves(botA).filter((m) => {
      if (m.slot.name === "Explosion" || m.slot.name === "Self-Destruct") {
        return botA.hpPercent <= 35 || oppHasBoosts || isEndgameSelfKO;
      }
      return true;
    });
    const validSwitches = getValidSwitches(obs).slice(0, 2);
    const useOppModel = getOpponentModelEnabled();
    const setupMult = useOppModel ? this.opponentModel.getSetupOrStatusMultiplier() : 1;
    const atkMult = useOppModel ? this.opponentModel.getAttackMultiplier() : 1;
    const oppMovesWithThreat = this.getOpponentMoveOptions(obs, plA)
      .map((m) => {
        const dmg = this.getCachedDamage(
          ctx,
          plA,
          botA,
          m.name,
          obs.weather,
          obs.botSide.reflectTurns > 0,
          obs.botSide.lightScreenTurns > 0
        ).maxPercent;
        const catMult = getMoveData(m.name).category === "Status" ? setupMult : atkMult;
        return { move: m, dmg, effWeight: m.weight * (10 + dmg) * catMult };
      })
      .sort((a, b) => b.dmg - a.dmg)
      .slice(0, 3);

    const botActions: BotAction[] = [
      ...validMoves.slice(0, 3).map((m) => ({
        type: "MOVE" as const,
        moveIndex: m.index,
        moveName: m.slot.name,
      })),
      ...validSwitches.map((sw) => ({
        type: "SWITCH" as const,
        partyIndex: sw.index,
        species: sw.mon.species,
      })),
    ];

    if (botActions.length === 0) {
      return evaluateBoardState(obs) * 0.25;
    }

    let bestActionVal = -Infinity;
    const nextDepth = remainingDepth - 1;
    const wSum = oppMovesWithThreat.reduce((s, o) => s + o.effWeight, 0) || 1;

    for (const act of botActions) {
      if (performance.now() - ctx.startTime >= ctx.softCutoffMs) break;
      let expected = 0;
      for (const om of oppMovesWithThreat) {
        const nextObs = this.simulateTurnTransition(obs, botA, plA, act, om.move.name, ctx);
        if (!nextObs) {
          expected += (om.effWeight / wSum) * -150;
          continue;
        }
        const v =
          nextDepth > 0
            ? this.expandSearchState(nextObs, nextDepth, ctx)
            : evaluateBoardState(nextObs) * 0.25;
        expected += (om.effWeight / wSum) * v;
      }
      if (expected > bestActionVal) bestActionVal = expected;
    }

    const finalVal = Number.isFinite(bestActionVal) ? bestActionVal : evaluateBoardState(obs) * 0.25;
    ctx.transposition.set(ttKey, finalVal);
    return finalVal;
  }

  private evaluateAction(
    obs: BattleObservation,
    botActive: PokemonState,
    playerActive: PokemonState,
    action: BotAction,
    oppMoves: OpponentMoveOption[],
    depth: number,
    botBestNonKODmg: number,
    benchEntry: { bestBench: PokemonState | null; oppBestOnBench: number; benchWins1v1: boolean },
    leafCache?: Map<string, number>
  ): number {
    let expectedScore = 0;

    if (action.type === "SWITCH") {
      const targetMon = obs.botSide.party[action.partyIndex];
      if (!targetMon) return -9999;

      const spikesDmg = calcSpikesDamagePercent(targetMon, obs.botSide.spikesLayers);
      const hpAfterSpikes = targetMon.hpPercent - spikesDmg;
      if (hpAfterSpikes <= 0) {
        return -300;
      }

      const oppBestDmgOnBot = this.getMaxOpponentDamagePercent(
        playerActive,
        botActive,
        obs.weather
      );
      let botBestDmgOnOpp = 0;
      for (const m of getValidMoves(botActive)) {
        if (m.slot.name === "Explosion" || m.slot.name === "Self-Destruct") continue;
        const d = calcGen3Damage(botActive, playerActive, m.slot.name, {
          weather: obs.weather,
        });
        if (d.maxPercent > botBestDmgOnOpp) botBestDmgOnOpp = d.maxPercent;
      }

      let targetBestDmgOnOpp = 0;
      for (const m of getValidMoves(targetMon)) {
        if (m.slot.name === "Explosion" || m.slot.name === "Self-Destruct") continue;
        const d = calcGen3Damage(targetMon, playerActive, m.slot.name, {
          weather: obs.weather,
        });
        if (d.maxPercent > targetBestDmgOnOpp) targetBestDmgOnOpp = d.maxPercent;
      }

      for (const oppMove of oppMoves) {
        const oppDmg = calcGen3Damage(playerActive, targetMon, oppMove.name, {
          weather: obs.weather,
        });
        const myHpLost = oppDmg.maxPercent + spikesDmg;
        const remainingHp = Math.max(0, targetMon.hpPercent - myHpLost);
        if (remainingHp <= 0) {
          expectedScore += oppMove.weight * -300;
          continue;
        }

        const isBotDisadvantaged =
          (oppBestDmgOnBot >= 45 || botBestDmgOnOpp < 20) &&
          !(playerActive.hpPercent <= 40 && botBestNonKODmg >= playerActive.hpPercent);
        const targetFlipsMatchup =
          myHpLost < 25 && remainingHp > 30 && targetBestDmgOnOpp >= 35;
        const avoidSacrificeSwitch = botActive.hpPercent < 25 && myHpLost >= 20;
        const matchupGain =
          isBotDisadvantaged && targetFlipsMatchup && !avoidSacrificeSwitch ? 45 : 0;

        const heuristicLeaf = matchupGain - myHpLost - 12;
        const blendedLeaf = this.blendWithValueNet(
          heuristicLeaf,
          obs,
          action,
          remainingHp,
          playerActive.hpPercent,
          action.partyIndex,
          leafCache
        );
        expectedScore += oppMove.weight * blendedLeaf;
      }

      if (this.isSwitchLoop(targetMon.species, botActive.species)) {
        expectedScore -= 80;
      }

      // Tie-breaker for equivalent switches: prefer Intimidate & strong matchup, preserve highest-level Ace if teammates exist
      const maxPartyLvl = Math.max(
        ...obs.botSide.party.filter((p) => !p.fainted && p.hpPercent > 0).map((p) => p.level)
      );
      const aliveTeammates = obs.botSide.party.filter((p) => !p.fainted && p.hpPercent > 0 && !p.isActive).length;
      const isTargetAce = aliveTeammates >= 2 && targetMon.level >= maxPartyLvl;
      const switchTieBreaker =
        (normalizeId(targetMon.ability) === "intimidate" ? 2 : 0) +
        Math.min(3, targetBestDmgOnOpp * 0.03) -
        (isTargetAce ? 2 : 0);

      return expectedScore + switchTieBreaker - depth * 0.1;
    }

    // MOVE action (Delta-HP with Speed order & average damage)
    const botDmg = calcGen3Damage(botActive, playerActive, action.moveName, {
      weather: obs.weather,
      isReflect: obs.playerSide.reflectTurns > 0,
      isLightScreen: obs.playerSide.lightScreenTurns > 0,
    });
    const botAvgDmg = (botDmg.minPercent + botDmg.maxPercent) / 2;

    const botAliveCount = obs.botSide.party.filter((p) => !p.fainted && p.hpPercent > 0).length;
    const playerAliveCount = obs.playerSide.party.filter(
      (p) => !p.fainted && p.hpPercent > 0
    ).length;
    const isEndgameSelfKO = obs.mode === "OPEN" && botAliveCount >= 2 && playerAliveCount === 1;

    const isSelfKO = action.moveName === "Explosion" || action.moveName === "Self-Destruct";
    const oppHasBoosts =
      playerActive.boosts.atk > 0 ||
      playerActive.boosts.spa > 0 ||
      playerActive.boosts.spe > 0;
    if (isSelfKO && botActive.hpPercent > 35 && !oppHasBoosts && !isEndgameSelfKO) {
      return -250;
    }

    const botSpeed = getEffectiveSpeedWithWeather(botActive, obs.weather);
    const playerSpeed = getEffectiveSpeedWithWeather(playerActive, obs.weather);
    const botPriority = PRIORITY_MOVES[action.moveName] ?? 0;
    const botHas2HKO = botBestNonKODmg >= playerActive.hpPercent / 2;
    const botMoveInfo = getMoveData(action.moveName);
    const botAcc = (botMoveInfo.accuracy ?? 100) / 100;
    const botIsPhysical = botMoveInfo.category !== "Status" && isGen3PhysicalType(botMoveInfo.type);
    const oppStatusNone = !playerActive.status || playerActive.status === "none";
    const lastAction = this.history.length > 0 ? this.history[this.history.length - 1].action : null;
    const lastTurnUsedYawnOnSame =
      lastAction !== null && lastAction.type === "MOVE" && lastAction.moveName === "Yawn";

    for (const oppMove of oppMoves) {
      const oppDmg = calcGen3Damage(playerActive, botActive, oppMove.name, {
        weather: obs.weather,
      });
      let oppAvgDmg = (oppDmg.minPercent + oppDmg.maxPercent) / 2;
      let oppPriority = PRIORITY_MOVES[oppMove.name] ?? 0;

      // Gen 3 Counter / Mirror Coat retaliation modeling (does not trigger while asleep/frozen; Ghost immune to Counter, Dark immune to Mirror Coat)
      const oppCanRetaliate = playerActive.status !== "slp" && playerActive.status !== "frz";
      if (oppCanRetaliate && oppMove.name === "Counter" && !botActive.types.includes("Ghost")) {
        oppPriority = -5;
        if (!isSelfKO && botIsPhysical && botAvgDmg >= 28) {
          oppAvgDmg = Math.min(100, botAvgDmg * 2);
        }
      } else if (oppCanRetaliate && oppMove.name === "Mirror Coat" && !botActive.types.includes("Dark")) {
        oppPriority = -5;
        if (!isSelfKO && !botIsPhysical && botAvgDmg >= 28) {
          oppAvgDmg = Math.min(100, botAvgDmg * 2);
        }
      }

      const botMovesFirst =
        botPriority !== oppPriority ? botPriority > oppPriority : botSpeed >= playerSpeed;

      let playerHpAfter = playerActive.hpPercent;
      let botHpAfter = botActive.hpPercent;
      let botExecutedMove = true;

      if (botMovesFirst) {
        playerHpAfter = Math.max(0, playerActive.hpPercent - botAvgDmg);
        if (isSelfKO) {
          botHpAfter = 0;
        } else if (playerHpAfter <= 0) {
          botHpAfter = botActive.hpPercent;
        } else {
          botHpAfter = Math.max(0, botActive.hpPercent - oppAvgDmg);
        }
      } else {
        const botHpAfterOpp = Math.max(0, botActive.hpPercent - oppAvgDmg);
        if (botHpAfterOpp <= 0) {
          botExecutedMove = false;
          botHpAfter = 0;
          playerHpAfter = playerActive.hpPercent;
        } else {
          playerHpAfter = Math.max(0, playerActive.hpPercent - botAvgDmg);
          botHpAfter = isSelfKO ? 0 : botHpAfterOpp;
        }
      }

      const oppHpLost = (playerActive.hpPercent - playerHpAfter) * botAcc;
      const myHpLost = botActive.hpPercent - botHpAfter;
      const koBonus = (playerHpAfter <= 0 ? 120 : 0) * botAcc;
      const endgameSelfKOBonus = (isSelfKO && playerHpAfter <= 0 && isEndgameSelfKO ? 200 : 0) * botAcc;
      const faintPenalty = botHpAfter <= 0 ? Math.round(botActive.hpPercent * 0.65) : 0;

      let utilityBonus = 0;
      if (botExecutedMove && botDmg.maxPercent === 0) {
        const isConfusionOrStatus =
          action.moveName === "Supersonic" ||
          action.moveName === "Swagger" ||
          action.moveName === "Confuse Ray" ||
          action.moveName === "Thunder Wave" ||
          action.moveName === "Toxic" ||
          action.moveName === "Poison Powder" ||
          action.moveName === "Will-O-Wisp" ||
          action.moveName === "Sleep Powder" ||
          action.moveName === "Spore" ||
          action.moveName === "Hypnosis" ||
          action.moveName === "Stun Spore" ||
          action.moveName === "Yawn";
        const isStatDebuff = STAT_DEBUFF_MOVES[action.moveName] !== undefined;

        if (botHas2HKO && (isConfusionOrStatus || isStatDebuff)) {
          utilityBonus = -20;
        } else if (isStatDebuff) {
          utilityBonus = this.scoreDebuffMove(
            action.moveName,
            botActive,
            playerActive,
            oppMoves,
            botBestNonKODmg,
            botSpeed,
            playerSpeed,
            benchEntry.bestBench,
            benchEntry.oppBestOnBench,
            botAliveCount,
            obs.weather
          );
        } else if (
          RECOVERY_MOVES.has(action.moveName) &&
          action.moveName !== "Rest" &&
          botActive.hpPercent >= 90
        ) {
          utilityBonus = -80;
        } else if (action.moveName === "Spikes") {
          if (obs.playerSide.spikesLayers >= 3 || playerAliveCount <= 1) {
            utilityBonus = -80;
          } else if (playerAliveCount >= 3) {
            utilityBonus = 25;
          }
        } else if (
          (action.moveName === "Whirlwind" || action.moveName === "Roar") &&
          playerAliveCount <= 1
        ) {
          utilityBonus = -80;
        } else if (
          action.moveName === "Toxic" ||
          action.moveName === "Poison Powder" ||
          action.moveName === "Thunder Wave" ||
          action.moveName === "Will-O-Wisp" ||
          action.moveName === "Yawn" ||
          action.moveName === "Sleep Powder" ||
          action.moveName === "Spore" ||
          action.moveName === "Hypnosis" ||
          action.moveName === "Stun Spore"
        ) {
          const oppTypes = playerActive.types;
          const oppAbility = normalizeId(playerActive.ability);
          const isImmuneToxic =
            (action.moveName === "Toxic" || action.moveName === "Poison Powder") &&
            (oppTypes.includes("Steel") || oppTypes.includes("Poison") || oppAbility === "immunity");
          const isImmuneTwave =
            action.moveName === "Thunder Wave" &&
            (oppTypes.includes("Ground") || oppAbility === "limber" || oppAbility === "voltabsorb");
          const isImmuneWisp =
            action.moveName === "Will-O-Wisp" &&
            (oppTypes.includes("Fire") || oppAbility === "waterveil");

          if (
            (!oppStatusNone && action.moveName !== "Yawn") ||
            isImmuneToxic ||
            isImmuneTwave ||
            isImmuneWisp
          ) {
            utilityBonus = -80;
          } else if (oppStatusNone && !botHas2HKO) {
            if (action.moveName === "Toxic" || action.moveName === "Poison Powder") {
              utilityBonus = 30 * botAcc;
            } else if (action.moveName === "Thunder Wave") {
              utilityBonus = 30;
            } else if (action.moveName === "Will-O-Wisp") {
              utilityBonus = 30 * botAcc;
            } else if (action.moveName === "Yawn") {
              if (!lastTurnUsedYawnOnSame) {
                utilityBonus = 38;
              }
            } else {
              utilityBonus = 30 * botAcc;
            }
          }
        }
      }

      // If slower and predicted KO'd before moving, preserve attack tie-breaker in case opp misses or uses utility
      const desperationTieBreaker = !botExecutedMove && botAvgDmg > 0 ? botAvgDmg * botAcc * 0.05 : 0;

      // Sac-for-Momentum: fainting after chipping/debuffing grants a healthy bench cleaner a free switch-in
      let sacMomentumBonus = 0;
      if (
        !isSelfKO &&
        botHpAfter <= 0 &&
        playerHpAfter > 0 &&
        botExecutedMove &&
        botAliveCount >= 2 &&
        benchEntry.benchWins1v1 &&
        benchEntry.oppBestOnBench >= 20 &&
        (botActive.hpPercent <= 35 || utilityBonus > 0)
      ) {
        sacMomentumBonus = Math.min(18, Math.round(benchEntry.oppBestOnBench * 0.35));
      }

      const heuristicLeaf =
        oppHpLost * 1.2 -
        myHpLost * 1.0 +
        koBonus +
        endgameSelfKOBonus +
        utilityBonus +
        sacMomentumBonus +
        desperationTieBreaker -
        faintPenalty;
      const blendedLeaf = this.blendWithValueNet(
        heuristicLeaf,
        obs,
        action,
        botHpAfter,
        playerHpAfter,
        null,
        leafCache
      );
      expectedScore += oppMove.weight * blendedLeaf;
    }

    if (
      getOpponentModelEnabled() &&
      !isSelfKO &&
      botBestNonKODmg >= 45 &&
      playerAliveCount >= 2 &&
      this.opponentModel.getStats().switchRateOnBadMatchup > 0.42
    ) {
      if (action.moveName === "Spikes" || botMoveInfo.category === "Status") {
        expectedScore += 12;
      }
    }

    return expectedScore;
  }

  private buildLeafObservation(
    obs: BattleObservation,
    action: BotAction,
    botHpAfter: number,
    playerHpAfter: number,
    switchTargetIndex: number | null
  ): BattleObservation {
    const botParty = obs.botSide.party.map((mon, idx) => {
      if (switchTargetIndex !== null) {
        if (idx === switchTargetIndex) {
          return { ...mon, hpPercent: botHpAfter, fainted: botHpAfter <= 0, isActive: true };
        }
        return mon.isActive ? { ...mon, isActive: false } : mon;
      }
      if (mon.isActive) {
        return { ...mon, hpPercent: botHpAfter, fainted: botHpAfter <= 0 };
      }
      return mon;
    });

    const botActive =
      switchTargetIndex !== null
        ? botParty[switchTargetIndex] ?? obs.botSide.active
        : obs.botSide.active
          ? { ...obs.botSide.active, hpPercent: botHpAfter, fainted: botHpAfter <= 0 }
          : null;

    const playerActive = obs.playerSide.active
      ? {
          ...obs.playerSide.active,
          hpPercent: playerHpAfter,
          fainted: playerHpAfter <= 0,
          boosts: { ...obs.playerSide.active.boosts },
        }
      : null;

    let playerSpikes = obs.playerSide.spikesLayers;
    if (action.type === "MOVE" && playerActive && !playerActive.fainted) {
      const debuff = STAT_DEBUFF_MOVES[action.moveName];
      if (debuff) {
        const ability = normalizeId(playerActive.ability);
        const blockedByAll = ALL_STAT_DROP_IMMUNE_ABILITIES.has(ability);
        const blockedByHyper = ability === "hypercutter" && debuff.stat === "atk";
        if (!blockedByAll && !blockedByHyper) {
          playerActive.boosts[debuff.stat] = Math.max(
            -6,
            playerActive.boosts[debuff.stat] - debuff.stages
          );
        }
      } else if (
        action.moveName === "Thunder Wave" &&
        (!playerActive.status || playerActive.status === "none") &&
        !playerActive.types.includes("Ground") &&
        normalizeId(playerActive.ability) !== "limber" &&
        normalizeId(playerActive.ability) !== "voltabsorb"
      ) {
        playerActive.status = "par";
      } else if (
        action.moveName === "Will-O-Wisp" &&
        (!playerActive.status || playerActive.status === "none") &&
        !playerActive.types.includes("Fire") &&
        normalizeId(playerActive.ability) !== "waterveil"
      ) {
        playerActive.status = "brn";
      } else if (
        action.moveName === "Toxic" &&
        (!playerActive.status || playerActive.status === "none") &&
        !playerActive.types.includes("Steel") &&
        !playerActive.types.includes("Poison") &&
        normalizeId(playerActive.ability) !== "immunity"
      ) {
        playerActive.status = "tox";
      } else if (action.moveName === "Spikes") {
        playerSpikes = Math.min(3, playerSpikes + 1);
      }
    }

    const playerParty = obs.playerSide.party.map((mon) =>
      mon.isActive && playerActive ? playerActive : mon
    );

    return {
      ...obs,
      botSide: { ...obs.botSide, active: botActive, party: botParty },
      playerSide: {
        ...obs.playerSide,
        active: playerActive,
        party: playerParty,
        spikesLayers: playerSpikes,
      },
    };
  }

  private blendWithValueNet(
    heuristicScore: number,
    obs: BattleObservation,
    action: BotAction,
    botHpAfter: number,
    playerHpAfter: number,
    switchTargetIndex: number | null,
    leafCache?: Map<string, number>
  ): number {
    const { enabled, mode, alpha, scoreScale } = getValueNetConfig();
    if (!enabled || mode !== "blend" || alpha <= 0) {
      return heuristicScore;
    }

    const actionKey =
      action.type === "MOVE" ? `M:${action.moveName}` : `S:${action.partyIndex}`;
    const cacheKey = `${actionKey}|${botHpAfter}|${playerHpAfter}`;
    const cachedVn = leafCache?.get(cacheKey);
    if (cachedVn !== undefined) {
      return (1 - alpha) * heuristicScore + alpha * cachedVn;
    }

    const leafObs = this.buildLeafObservation(
      obs,
      action,
      botHpAfter,
      playerHpAfter,
      switchTargetIndex
    );
    const winProb = evaluateWithValueNet(leafObs);
    if (winProb === null) {
      return heuristicScore;
    }

    const vnScore = (2 * winProb - 1) * scoreScale;
    leafCache?.set(cacheKey, vnScore);
    return (1 - alpha) * heuristicScore + alpha * vnScore;
  }

  private applyValueNetTieBreaker(
    obs: BattleObservation,
    botActive: PokemonState,
    playerActive: PokemonState,
    scoredActions: ScoredAction[]
  ): ScoredAction[] {
    const { enabled, mode, alpha, scoreScale, minAliveTotal, tieGap } = getValueNetConfig();
    if (!enabled || mode !== "tiebreaker" || alpha <= 0 || obs.mode !== "OPEN") {
      return scoredActions;
    }
    if (scoredActions.length < 2) {
      return scoredActions;
    }

    const botAlive = obs.botSide.party.filter((m) => !m.fainted && m.hpPercent > 0).length;
    const oppAlive = obs.playerSide.party.filter((m) => !m.fainted && m.hpPercent > 0).length;
    if (botAlive + oppAlive < minAliveTotal) {
      return scoredActions;
    }

    const topScore = scoredActions[0].score;
    const tiedCount = scoredActions.filter((a) => topScore - a.score <= tieGap).length;
    if (tiedCount < 2) {
      return scoredActions;
    }

    this.tieBreakerTriggers++;
    const oppMaxOnBot = this.getMaxOpponentDamagePercent(playerActive, botActive, obs.weather);

    const adjusted = scoredActions.map((item) => {
      if (topScore - item.score > tieGap) {
        return item;
      }
      if (item.action.type === "SWITCH" && this.isSwitchLoop(item.action.species, botActive.species)) {
        return item;
      }

      let botHpAfter = botActive.hpPercent;
      let playerHpAfter = playerActive.hpPercent;
      let switchTargetIdx: number | null = null;

      if (item.action.type === "SWITCH") {
        switchTargetIdx = item.action.partyIndex;
        const targetMon = obs.botSide.party[switchTargetIdx];
        if (!targetMon) return item;
        const spikesDmg = calcSpikesDamagePercent(targetMon, obs.botSide.spikesLayers);
        const oppThreat = this.getMaxOpponentDamagePercent(playerActive, targetMon, obs.weather);
        botHpAfter = Math.max(0, targetMon.hpPercent - spikesDmg - oppThreat);
      } else {
        const dmg = calcGen3Damage(botActive, playerActive, item.action.moveName, {
          weather: obs.weather,
          isReflect: obs.playerSide.reflectTurns > 0,
          isLightScreen: obs.playerSide.lightScreenTurns > 0,
        });
        const avgDmg = (dmg.minPercent + dmg.maxPercent) / 2;
        playerHpAfter = Math.max(0, playerActive.hpPercent - avgDmg);
        const isSelfKO =
          item.action.moveName === "Explosion" || item.action.moveName === "Self-Destruct";
        botHpAfter = isSelfKO ? 0 : Math.max(0, botActive.hpPercent - oppMaxOnBot);
      }

      const leafObs = this.buildLeafObservation(
        obs,
        item.action,
        botHpAfter,
        playerHpAfter,
        switchTargetIdx
      );
      const winProb = evaluateWithValueNet(leafObs);
      if (winProb === null) return item;

      const vnAdjust = alpha * (2 * winProb - 1) * scoreScale;
      return { action: item.action, score: item.score + vnAdjust };
    });

    return adjusted.sort((a, b) => b.score - a.score);
  }

  private evaluateBenchCleanEntry(
    obs: BattleObservation,
    playerActive: PokemonState
  ): { bestBench: PokemonState | null; oppBestOnBench: number; benchWins1v1: boolean } {
    let bestBench: PokemonState | null = null;
    let bestValue = -Infinity;
    let bestOppThreat = 0;
    let bestWins = false;

    for (const sw of getValidSwitches(obs)) {
      const spikesDmg = calcSpikesDamagePercent(sw.mon, obs.botSide.spikesLayers);
      const hpAfterSpikes = sw.mon.hpPercent - spikesDmg;
      if (hpAfterSpikes <= 20) continue;

      const oppThreat = this.getMaxOpponentDamagePercent(playerActive, sw.mon, obs.weather);
      let offense = 0;
      for (const m of getValidMoves(sw.mon)) {
        if (m.slot.name === "Explosion" || m.slot.name === "Self-Destruct") continue;
        const d = calcGen3Damage(sw.mon, playerActive, m.slot.name, { weather: obs.weather });
        const avg = (d.minPercent + d.maxPercent) / 2;
        if (avg > offense) offense = avg;
      }

      const val = hpAfterSpikes + offense * 1.2 - oppThreat * 0.8;
      if (val > bestValue) {
        bestValue = val;
        bestBench = sw.mon;
        bestOppThreat = oppThreat;
        bestWins = offense >= 28 && hpAfterSpikes > oppThreat;
      }
    }

    return {
      bestBench,
      oppBestOnBench: bestOppThreat,
      benchWins1v1: bestWins,
    };
  }

  private scoreDebuffMove(
    moveName: string,
    botActive: PokemonState,
    playerActive: PokemonState,
    oppMoves: OpponentMoveOption[],
    botBestNonKODmg: number,
    botSpeed: number,
    playerSpeed: number,
    bestBench: PokemonState | null,
    oppBestOnBench: number,
    botAliveCount: number,
    weather: WeatherType
  ): number {
    const spec = STAT_DEBUFF_MOVES[moveName];
    if (!spec) return 0;

    // Only debuff when opponent is healthy enough and bot cannot already 2HKO / chunk cleanly
    if (playerActive.hpPercent < 50 || botBestNonKODmg >= 35) {
      return 0;
    }

    // Do not waste final HP of the last Pokémon clicking debuffs while taking heavy damage
    const oppThreatActive = this.getMaxOpponentDamagePercent(playerActive, botActive, weather);
    if (botAliveCount <= 1 && oppThreatActive >= 35) {
      return 0;
    }

    const oppAb = normalizeId(playerActive.ability);
    if (oppAb && ALL_STAT_DROP_IMMUNE_ABILITIES.has(oppAb)) {
      return 0;
    }

    if (spec.stat === "atk") {
      if (oppAb === "hypercutter" || playerActive.boosts.atk <= -2) {
        return 0;
      }
      const physicalOppMoves = oppMoves.filter((om) => {
        const info = getMoveData(om.name);
        return info.category !== "Status" && isGen3PhysicalType(info.type);
      });
      if (physicalOppMoves.length === 0) return 0;

      let maxPhysThreat = 0;
      for (const om of physicalOppMoves) {
        const dmgActive = calcGen3Damage(playerActive, botActive, om.name, { weather });
        if (dmgActive.maxPercent > maxPhysThreat) maxPhysThreat = dmgActive.maxPercent;
        if (bestBench) {
          const dmgBench = calcGen3Damage(playerActive, bestBench, om.name, { weather });
          if (dmgBench.maxPercent > maxPhysThreat) maxPhysThreat = dmgBench.maxPercent;
        }
      }
      if (maxPhysThreat < 25) return 0;

      const base = spec.stages >= 2 ? 42 : 34;
      return playerActive.boosts.atk === 0 ? base : base - 8;
    }

    if (spec.stat === "spe") {
      if (playerActive.boosts.spe <= -2) return 0;
      const benchSpeed = bestBench ? getEffectiveSpeedWithWeather(bestBench, weather) : 0;
      const helpsActive = playerSpeed >= botSpeed && playerSpeed * 0.5 < botSpeed;
      const helpsBench = bestBench !== null && playerSpeed >= benchSpeed && playerSpeed * 0.5 < benchSpeed;
      if (!helpsActive && !helpsBench) return 0;
      return spec.stages >= 2 ? 32 : 22;
    }

    // Defense drop ("def") - Hyper Cutter does NOT block Def drops
    if (playerActive.boosts.def <= -2) return 0;
    if (botAliveCount <= 1 && oppThreatActive >= 30) return 0;
    const hasPhysicalAttack = (mList: MoveSlot[]) =>
      mList.some((m) => {
        if (m.pp <= 0 || m.disabled) return false;
        const info = getMoveData(m.name);
        return info.category !== "Status" && isGen3PhysicalType(info.type);
      });
    const activeCanExploit = hasPhysicalAttack(botActive.moves ?? []);
    const benchCanExploit = bestBench ? hasPhysicalAttack(bestBench.moves ?? []) : false;
    if (!activeCanExploit && !benchCanExploit) return 0;

    return spec.stages >= 2 ? 28 : 18;
  }

  private isSwitchLoop(targetSpecies: string, currentSpecies: string): boolean {
    if (this.history.length < 2) return false;
    const recentSwitches = this.history.filter((h) => h.action.type === "SWITCH");
    return recentSwitches.some(
      (h) => h.activeSpecies === targetSpecies && h.action.type === "SWITCH" && h.action.species === currentSpecies
    );
  }

  private selectWithTier4(scored: ScoredAction[], deterministic: boolean): BotAction {
    if (scored.length === 0) {
      return { type: "MOVE", moveIndex: 0, moveName: "Struggle" };
    }
    if (deterministic || scored.length === 1) {
      return scored[0].action;
    }

    const best = scored[0];
    const second = scored[1];
    if (Math.abs(best.score - second.score) <= 5) {
      let primaryProb = 0.75;
      if (getOpponentModelEnabled()) {
        const stats = this.opponentModel.getStats();
        if (stats.switchRateOnBadMatchup > 0.45) primaryProb = 0.65;
        else if (stats.attackPreference > 0.82) primaryProb = 0.9;
      }
      return Math.random() < primaryProb ? best.action : second.action;
    }
    return best.action;
  }
}
