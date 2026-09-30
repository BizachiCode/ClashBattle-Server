// src/modules/utils/SeededRng.ts

/**
 * Simple deterministic RNG (xorshift32) based on a string/number seed.
 * Same seed => same sequence of numbers.
 */
export class SeededRng {
  private state: number;

  constructor(seed: number | string) {
    this.state = SeededRng.hashSeed(seed);
    if (this.state === 0) {
      // Avoid zero state (xorshift degenerate case)
      this.state = 0x1a2b3c4d;
    }
  }

  /** Hashes a string/number seed into a 32-bit unsigned integer. */
  private static hashSeed(seed: number | string): number {
    const str = typeof seed === "number" ? seed.toString() : seed;
    let h = 2166136261 >>> 0; // FNV-1a base
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  /** Returns a float in [0, 1). */
  nextFloat(): number {
    let x = this.state;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.state = x >>> 0;

    return (this.state >>> 0) / 0xffffffff;
  }

  /** Returns an integer in [minInclusive, maxInclusive]. */
  nextInt(minInclusive: number, maxInclusive: number): number {
    if (maxInclusive < minInclusive) {
      [minInclusive, maxInclusive] = [maxInclusive, minInclusive];
    }

    const range = maxInclusive - minInclusive + 1;
    const value = Math.floor(this.nextFloat() * range);
    return minInclusive + value;
  }
}
