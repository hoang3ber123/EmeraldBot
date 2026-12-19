import fs from "node:fs";
import path from "node:path";
import { extractBattleFeatures, FEATURE_DIM } from "./stateFeatures.js";
import type { BattleObservation } from "./types.js";

interface RawLayerWeights {
  W: number[][];
  b: number[];
}

interface RawValueNetFile {
  featureDim: number;
  architecture: number[];
  activations: string[];
  layers: RawLayerWeights[];
}

interface CompiledLayer {
  inDim: number;
  outDim: number;
  wFlat: Float64Array;
  b: Float64Array;
  activation: string;
}

interface CompiledModel {
  featureDim: number;
  layers: CompiledLayer[];
  buffers: Float64Array[];
}

let cachedModel: CompiledModel | null | undefined;
let loadWarned = false;

function compileWeights(raw: RawValueNetFile): CompiledModel | null {
  if (raw.featureDim !== FEATURE_DIM) {
    console.warn(
      `[ValueNetwork] featureDim mismatch: expected ${FEATURE_DIM}, got ${raw.featureDim}. Disabling Value Net.`
    );
    return null;
  }

  if (!Array.isArray(raw.layers) || raw.layers.length === 0) {
    console.warn("[ValueNetwork] Invalid layers array in weights file. Disabling Value Net.");
    return null;
  }

  const layers: CompiledLayer[] = [];
  const buffers: Float64Array[] = [];

  for (let i = 0; i < raw.layers.length; i++) {
    const layer = raw.layers[i];
    const inDim = layer.W.length;
    const outDim = layer.b.length;
    if (inDim === 0 || outDim === 0 || layer.W[0]?.length !== outDim) {
      console.warn(`[ValueNetwork] Invalid shape at layer ${i}. Disabling Value Net.`);
      return null;
    }

    const wFlat = new Float64Array(inDim * outDim);
    for (let r = 0; r < inDim; r++) {
      const row = layer.W[r];
      const offset = r * outDim;
      for (let c = 0; c < outDim; c++) {
        const val = row[c];
        if (!Number.isFinite(val)) {
          console.warn(`[ValueNetwork] Non-finite weight at layer ${i}. Disabling Value Net.`);
          return null;
        }
        wFlat[offset + c] = val;
      }
    }

    const b = new Float64Array(outDim);
    for (let c = 0; c < outDim; c++) {
      const val = layer.b[c];
      if (!Number.isFinite(val)) {
        console.warn(`[ValueNetwork] Non-finite bias at layer ${i}. Disabling Value Net.`);
        return null;
      }
      b[c] = val;
    }

    const activation = raw.activations?.[i] ?? (i === raw.layers.length - 1 ? "sigmoid" : "relu");
    layers.push({ inDim, outDim, wFlat, b, activation });
    buffers.push(new Float64Array(outDim));
  }

  return { featureDim: raw.featureDim, layers, buffers };
}

function getModel(): CompiledModel | null {
  if (cachedModel !== undefined) {
    return cachedModel;
  }

  const weightsPath = path.resolve(process.cwd(), "data/value_net_weights.json");
  try {
    if (!fs.existsSync(weightsPath)) {
      if (!loadWarned) {
        console.warn(`[ValueNetwork] Weights file not found at ${weightsPath}. Falling back to heuristic only.`);
        loadWarned = true;
      }
      cachedModel = null;
      return null;
    }

    const rawText = fs.readFileSync(weightsPath, "utf8");
    const parsed = JSON.parse(rawText) as RawValueNetFile;
    cachedModel = compileWeights(parsed);
    return cachedModel;
  } catch (err) {
    if (!loadWarned) {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn(`[ValueNetwork] Failed to load weights: ${msg}. Falling back to heuristic only.`);
      loadWarned = true;
    }
    cachedModel = null;
    return null;
  }
}

export function isValueNetReady(): boolean {
  return getModel() !== null;
}

export function predictWinProb(features: number[]): number | null {
  const model = getModel();
  if (!model || features.length !== model.featureDim) {
    return null;
  }

  const { layers, buffers } = model;
  let inputLen = features.length;

  for (let l = 0; l < layers.length; l++) {
    const { inDim, outDim, wFlat, b, activation } = layers[l];
    const out = buffers[l];

    if (l === 0) {
      for (let c = 0; c < outDim; c++) {
        out[c] = b[c];
      }
      for (let r = 0; r < inputLen; r++) {
        const x = features[r];
        if (!Number.isFinite(x)) return null;
        if (x === 0) continue;
        const offset = r * outDim;
        for (let c = 0; c < outDim; c++) {
          out[c] += x * wFlat[offset + c];
        }
      }
    } else {
      const prev = buffers[l - 1];
      for (let c = 0; c < outDim; c++) {
        out[c] = b[c];
      }
      for (let r = 0; r < inDim; r++) {
        const x = prev[r];
        if (x === 0) continue;
        const offset = r * outDim;
        for (let c = 0; c < outDim; c++) {
          out[c] += x * wFlat[offset + c];
        }
      }
    }

    if (activation === "relu") {
      for (let c = 0; c < outDim; c++) {
        if (out[c] < 0) out[c] = 0;
      }
    } else if (activation === "sigmoid") {
      for (let c = 0; c < outDim; c++) {
        const z = Math.max(-30, Math.min(30, out[c]));
        out[c] = 1 / (1 + Math.exp(-z));
      }
    }
    inputLen = outDim;
  }

  const prob = buffers[layers.length - 1][0];
  return Number.isFinite(prob) ? prob : null;
}

export function evaluateWithValueNet(obs: BattleObservation): number | null {
  const features = extractBattleFeatures(obs);
  return predictWinProb(features);
}
