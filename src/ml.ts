// Scores a token with the model trained by python/ml_train.py (gradient-boosted trees exported to
// data/model.json): estimated probability that buying at the 45 SOL crossing makes money.
import { existsSync, readFileSync } from "node:fs";
import { log } from "./log";

interface Tree { feature: number[]; threshold: number[]; left: number[]; right: number[]; value: number[] }
interface Model {
  features: string[];
  fill: number;
  learning_rate: number;
  init_log_odds: number;
  trees: Tree[];
  threshold: number; // live buy threshold (top 10% of training scores)
  meta: Record<string, unknown>;
}

export class TokenModel {
  private constructor(private m: Model) {}

  static load(path = "data/model.json"): TokenModel | null {
    if (!existsSync(path)) return null;
    try {
      const m = JSON.parse(readFileSync(path, "utf8")) as Model;
      log.info(`ml model: ${m.trees.length} trees, ${m.features.length} features, threshold ${m.threshold.toFixed(3)}, ${JSON.stringify(m.meta)}`);
      return new TokenModel(m);
    } catch (e: any) {
      log.warn(`ml model not loaded: ${e.message}`);
      return null;
    }
  }

  get threshold(): number {
    return this.m.threshold;
  }

  /** Probability (0..1). Missing or non-finite features use the training fill value. */
  score(f: Record<string, number>): number {
    const x = this.m.features.map((k) => (Number.isFinite(f[k]) ? f[k] : this.m.fill));
    let z = this.m.init_log_odds;
    for (const t of this.m.trees) {
      let n = 0;
      while (t.left[n] !== -1) n = x[t.feature[n]] <= t.threshold[n] ? t.left[n] : t.right[n];
      z += this.m.learning_rate * t.value[n];
    }
    return 1 / (1 + Math.exp(-z));
  }
}
