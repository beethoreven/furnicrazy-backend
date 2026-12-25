import { fingerprint, PUBLISHED, readPublished, type Numbers } from 'furnicrazy-core/content';

/** Not asked for more often than this. */
const FRESH_SECONDS = 60;
const PATIENCE_SECONDS = 8;
const MOST_BYTES = 65_536;
/** How many earlier versions are tried when the newest one has a mistake. */
const MOST_EARLIER = 10;

/** A file on GitHub: where files are, which repository, which branch, which file. */
const ON_GITHUB = /^(https?:\/\/[^/]+)\/([^/]+\/[^/]+)\/([^/]+)\/(.+)$/;

async function read(address: string): Promise<string> {
  const response = await fetch(address, { signal: AbortSignal.timeout(PATIENCE_SECONDS * 1000), cache: 'no-store' });
  const text = response.ok ? await response.text() : '';
  if (!response.ok || text.length > MOST_BYTES) throw new Error(`status ${response.status}`);
  return text;
}

/**
 * The numbers every match uses unless its host brings others. They come with the program, and newer ones are read from
 * an address, so that they can change without a new version. If they cannot be read, or something in them is not allowed, the last ones stay.
 */
export class PublishedNumbers {
  current: Numbers = PUBLISHED;
  private readonly address: string;
  private readonly api: string;
  private asked = Number.NEGATIVE_INFINITY;
  /** What was read last. The same again needs no checking, which would hold up the matches that are being played. */
  private text: string | null = null;
  /** Whether `current` has been read since this process started. */
  private hasRead = false;

  constructor(address: string, api = 'https://api.github.com') {
    this.address = address;
    this.api = api;
  }

  /** The same as on a page that has the same numbers. */
  get mark(): string {
    return fingerprint(this.current);
  }

  /** Looks for newer numbers. Nobody has to wait for it: a match takes what is there when it starts. */
  async refresh(now = performance.now() / 1000): Promise<void> {
    if (!this.address || now - this.asked < FRESH_SECONDS) return;
    this.asked = now;
    try {
      if (this.take(await read(this.address)) || this.hasRead) return;
      // A process that has just started remembers nothing, so it looks for the version that was used before the mistake.
      await this.lookBack();
    } catch (error) {
      console.warn(`published numbers not read: ${error instanceof Error ? error.message : 'unknown reason'}`);
    }
  }

  private take(text: string): boolean {
    if (text === this.text) return true;
    const found = readPublished(text);
    if (!found.numbers) {
      console.warn(`published numbers not used: ${found.issues.slice(0, 5).join('; ')}`);
      return false;
    }
    if (found.skipped.length > 0) console.warn(`published numbers passed over: ${found.skipped.join(', ')}`);
    this.current = found.numbers;
    this.text = text;
    this.hasRead = true;
    return true;
  }

  private async lookBack() {
    const [, files, repository, branch, path] = ON_GITHUB.exec(this.address) ?? [];
    if (!files) return;
    const list = await read(`${this.api}/repos/${repository}/commits?sha=${branch}&path=${path}&per_page=${MOST_EARLIER + 1}`);
    const [, ...earlier] = JSON.parse(list) as { sha: string }[];
    for (const { sha } of earlier) if (this.take(await read(`${files}/${repository}/${sha}/${path}`))) return;
  }
}
