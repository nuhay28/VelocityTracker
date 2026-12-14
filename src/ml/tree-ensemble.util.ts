export interface TrainingSample {
  features: number[];
  target: number;
}

export type RegressionNode =
  | {
      isLeaf: true;
      value: number;
    }
  | {
      isLeaf: false;
      featureIdx: number;
      threshold: number;
      left: RegressionNode;
      right: RegressionNode;
    };

export interface EnsembleOptions {
  treeCount: number;
  maxDepth: number;
  minLeafSamples: number;
  seed: number;
}

function createMulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

function meanTarget(samples: TrainingSample[], indices: number[]): number {
  if (indices.length === 0) return 0;
  let sum = 0;
  for (const idx of indices) {
    sum += samples[idx].target;
  }
  return sum / indices.length;
}

function buildCartTree(
  samples: TrainingSample[],
  indices: number[],
  depth: number,
  maxDepth: number,
  minLeafSamples: number,
  numFeatures: number,
): RegressionNode {
  const leafValue = meanTarget(samples, indices);
  if (depth >= maxDepth || indices.length < minLeafSamples * 2) {
    return { isLeaf: true, value: leafValue };
  }

  let totalSum = 0;
  for (const idx of indices) {
    totalSum += samples[idx].target;
  }
  const parentScore = (totalSum * totalSum) / indices.length;

  let bestGain = 1e-9;
  let bestFeature = -1;
  let bestThreshold = 0;

  for (let f = 0; f < numFeatures; f++) {
    const sorted = [...indices].sort(
      (a, b) => samples[a].features[f] - samples[b].features[f],
    );
    const minVal = samples[sorted[0]].features[f];
    const maxVal = samples[sorted[sorted.length - 1]].features[f];
    if (maxVal - minVal < 1e-9) continue;

    // Candidate quantile cutpoints (up to 16 bins) evaluated in one O(n) linear scan
    const binCount = 16;
    const candidates: number[] = [];
    for (let b = 1; b < binCount; b++) {
      const pos = Math.floor((b * sorted.length) / binCount);
      const val = samples[sorted[pos]].features[f];
      if (candidates.length === 0 || val > candidates[candidates.length - 1] + 1e-9) {
        candidates.push(val);
      }
    }

    let leftCount = 0;
    let leftSum = 0;
    let candPtr = 0;

    for (let i = 0; i < sorted.length - 1; i++) {
      const s = samples[sorted[i]];
      leftCount += 1;
      leftSum += s.target;

      const nextVal = samples[sorted[i + 1]].features[f];
      if (nextVal <= s.features[f] + 1e-9) continue;

      while (candPtr < candidates.length && candidates[candPtr] < s.features[f]) {
        candPtr++;
      }
      if (candPtr >= candidates.length) break;

      if (s.features[f] <= candidates[candPtr] && candidates[candPtr] < nextVal) {
        if (leftCount >= minLeafSamples && sorted.length - leftCount >= minLeafSamples) {
          const rightCount = sorted.length - leftCount;
          const rightSum = totalSum - leftSum;
          const score =
            (leftSum * leftSum) / leftCount + (rightSum * rightSum) / rightCount - parentScore;
          if (score > bestGain) {
            bestGain = score;
            bestFeature = f;
            bestThreshold = (s.features[f] + nextVal) * 0.5;
          }
        }
        candPtr++;
      }
    }
  }

  if (bestFeature === -1) {
    return { isLeaf: true, value: leafValue };
  }

  const leftIdx: number[] = [];
  const rightIdx: number[] = [];
  for (const idx of indices) {
    if (samples[idx].features[bestFeature] <= bestThreshold) {
      leftIdx.push(idx);
    } else {
      rightIdx.push(idx);
    }
  }

  if (leftIdx.length < minLeafSamples || rightIdx.length < minLeafSamples) {
    return { isLeaf: true, value: leafValue };
  }

  return {
    isLeaf: false,
    featureIdx: bestFeature,
    threshold: bestThreshold,
    left: buildCartTree(samples, leftIdx, depth + 1, maxDepth, minLeafSamples, numFeatures),
    right: buildCartTree(samples, rightIdx, depth + 1, maxDepth, minLeafSamples, numFeatures),
  };
}

function predictSingleTree(node: RegressionNode, features: number[]): number {
  let curr = node;
  while (!curr.isLeaf) {
    curr = features[curr.featureIdx] <= curr.threshold ? curr.left : curr.right;
  }
  return curr.value;
}

/** Fits a deterministic bagged CART regression ensemble in pure TypeScript. */
export function fitBaggedEnsemble(
  samples: TrainingSample[],
  options: EnsembleOptions,
): RegressionNode[] {
  if (samples.length === 0) return [];
  const numFeatures = samples[0].features.length;
  const rng = createMulberry32(options.seed);
  const bootstrapSize = Math.min(samples.length, 1500);
  const trees: RegressionNode[] = [];

  for (let t = 0; t < options.treeCount; t++) {
    const bootIndices: number[] = [];
    for (let i = 0; i < bootstrapSize; i++) {
      bootIndices.push(Math.floor(rng() * samples.length));
    }
    trees.push(
      buildCartTree(
        samples,
        bootIndices,
        0,
        options.maxDepth,
        options.minLeafSamples,
        numFeatures,
      ),
    );
  }
  return trees;
}

export function predictBaggedEnsemble(trees: RegressionNode[], features: number[]): number {
  if (trees.length === 0) return 1;
  let sum = 0;
  for (const tree of trees) {
    sum += predictSingleTree(tree, features);
  }
  return sum / trees.length;
}
