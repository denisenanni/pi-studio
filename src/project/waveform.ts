// Waveform peaks for the Inspector: each channel of a decoded sample, reduced to min and max per bucket.
// Pure, so the drawing and the tests share one rule.

export type Peaks = { min: Float32Array; max: Float32Array };

/** The lowest and highest sample in each of `buckets` equal runs of frames. A bucket always holds at least
 *  one frame, so a sample shorter than the bucket count repeats its frames. Empty input gives zeros. */
export function bucketPeaks(samples: Float32Array, count: number): Peaks {
  const buckets = Math.floor(count);
  const min = new Float32Array(Math.max(0, buckets));
  const max = new Float32Array(Math.max(0, buckets));
  const n = samples.length;
  if (buckets < 1 || n === 0) return { min, max };
  for (let b = 0; b < buckets; b++) {
    const from = Math.floor((b * n) / buckets);
    const to = Math.max(from + 1, Math.floor(((b + 1) * n) / buckets));
    let lo = Infinity;
    let hi = -Infinity;
    for (let i = from; i < to; i++) {
      const v = samples[i];
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
    min[b] = lo;
    max[b] = hi;
  }
  return { min, max };
}

/** The peaks of a channel at `columns` columns (for drawing): each column takes the min of the buckets it covers
 *  and the max of them. Fewer buckets than columns repeats buckets. */
export function columnPeaks(p: Peaks, columns: number): Peaks {
  const n = p.min.length;
  const cols = Math.max(0, Math.floor(columns));
  const min = new Float32Array(cols);
  const max = new Float32Array(cols);
  if (cols < 1 || n === 0) return { min, max };
  for (let c = 0; c < cols; c++) {
    const from = Math.floor((c * n) / cols);
    const to = Math.max(from + 1, Math.floor(((c + 1) * n) / cols));
    let lo = Infinity;
    let hi = -Infinity;
    for (let b = from; b < to; b++) {
      if (p.min[b] < lo) lo = p.min[b];
      if (p.max[b] > hi) hi = p.max[b];
    }
    min[c] = lo;
    max[c] = hi;
  }
  return { min, max };
}
