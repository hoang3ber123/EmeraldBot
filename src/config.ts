import type { BotMode } from "./types.js";

export const BOT_MODE: BotMode = "OPEN";

export const TIME_BUDGET_MS = 70;

export type ValueNetMode = "blend" | "tiebreaker";

export const USE_VALUE_NET: boolean = process.env.USE_VALUE_NET === "true";

export const USE_DEEP_SEARCH: boolean = process.env.USE_DEEP_SEARCH !== "false";

export function getDeepSearchEnabled(): boolean {
  return process.env.USE_DEEP_SEARCH !== undefined
    ? process.env.USE_DEEP_SEARCH !== "false"
    : USE_DEEP_SEARCH;
}

export const USE_SMART_LEAD: boolean = process.env.USE_SMART_LEAD !== "false";

export function getSmartLeadEnabled(): boolean {
  return process.env.USE_SMART_LEAD !== undefined
    ? process.env.USE_SMART_LEAD !== "false"
    : USE_SMART_LEAD;
}

export const USE_OPPONENT_MODEL: boolean = process.env.USE_OPPONENT_MODEL === "true";

export function getOpponentModelEnabled(): boolean {
  return process.env.USE_OPPONENT_MODEL !== undefined
    ? process.env.USE_OPPONENT_MODEL === "true"
    : USE_OPPONENT_MODEL;
}

export const VALUE_NET_MODE: ValueNetMode =
  process.env.VALUE_NET_MODE === "blend" ? "blend" : "tiebreaker";

export const VALUE_NET_MIN_ALIVE_TOTAL = 8;
export const VALUE_NET_TIE_GAP = 25;

const parsedAlpha = Number(process.env.VALUE_NET_ALPHA);
export const VALUE_NET_ALPHA: number =
  Number.isFinite(parsedAlpha) && parsedAlpha >= 0 && parsedAlpha <= 1 ? parsedAlpha : 0.20;

// Maps (2 * P(win) - 1) in [-1, 1] to [-150, +150], matching gen3Evaluator & Expectimax turn scores
export const VALUE_NET_SCORE_SCALE = 150;

export function getValueNetConfig(): {
  enabled: boolean;
  mode: ValueNetMode;
  alpha: number;
  scoreScale: number;
  minAliveTotal: number;
  tieGap: number;
} {
  const enabled =
    process.env.USE_VALUE_NET !== undefined
      ? process.env.USE_VALUE_NET === "true"
      : USE_VALUE_NET;
  const mode: ValueNetMode =
    process.env.VALUE_NET_MODE !== undefined
      ? process.env.VALUE_NET_MODE === "blend"
        ? "blend"
        : "tiebreaker"
      : VALUE_NET_MODE;
  const envAlpha =
    process.env.VALUE_NET_ALPHA !== undefined ? Number(process.env.VALUE_NET_ALPHA) : NaN;
  const alpha =
    Number.isFinite(envAlpha) && envAlpha >= 0 && envAlpha <= 1 ? envAlpha : VALUE_NET_ALPHA;
  return {
    enabled,
    mode,
    alpha,
    scoreScale: VALUE_NET_SCORE_SCALE,
    minAliveTotal: VALUE_NET_MIN_ALIVE_TOTAL,
    tieGap: VALUE_NET_TIE_GAP,
  };
}

export interface EvalWeights {
  hpPercentDiff: number;
  aliveCountDiff: number;
  speedAdvantage: number;
  statBoostDiff: number;
  spikesLayerPenalty: number;
  statusPenalty: number;
}

export const EVAL_WEIGHTS: EvalWeights = {
  hpPercentDiff: 1.2,
  aliveCountDiff: 120.0,
  speedAdvantage: 25.0,
  statBoostDiff: 18.0,
  spikesLayerPenalty: 14.0,
  statusPenalty: 25.0,
};
