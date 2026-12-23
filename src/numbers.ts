import { PUBLISHED, readPublished, type Numbers } from 'furnicrazy-core/content';

/** Not asked for more often than this. */
const FRESH_SECONDS = 60;
const PATIENCE_SECONDS = 8;
const MOST_BYTES = 65_536;

/**
 * The numbers every match uses unless its host brings others. They come with the program, and newer ones are read from
 * an address, so that they can change without a new version. If they cannot be read, or something in them is not allowed, the last ones stay.
 */
export class PublishedNumbers {
  current: Numbers = PUBLISHED;
  private readonly address: string;
  private asked = Number.NEGATIVE_INFINITY;

  constructor(address: string) {
    this.address = address;
  }

  /** Looks for newer numbers. Nobody has to wait for it: a match takes what is there when it starts. */
  async refresh(now = performance.now() / 1000): Promise<void> {
    if (!this.address || now - this.asked < FRESH_SECONDS) return;
    this.asked = now;
    try {
      const response = await fetch(this.address, { signal: AbortSignal.timeout(PATIENCE_SECONDS * 1000), cache: 'no-store' });
      const text = response.ok ? await response.text() : '';
      if (!response.ok || text.length > MOST_BYTES) return console.warn(`published numbers not used: status ${response.status}`);
      const read = readPublished(text);
      if (!read.numbers) return console.warn(`published numbers not used: ${read.issues.slice(0, 5).join('; ')}`);
      this.current = read.numbers;
      if (read.skipped.length > 0) console.warn(`published numbers passed over: ${read.skipped.join(', ')}`);
    } catch (error) {
      console.warn(`published numbers not read: ${error instanceof Error ? error.message : 'unknown reason'}`);
    }
  }
}
