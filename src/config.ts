import type { BotMode } from "./types.js";

export const BOT_MODE: BotMode = "OPEN";

export const TIME_BUDGET_MS = 70;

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
