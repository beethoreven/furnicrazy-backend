import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PublishedNumbers } from '../src/numbers.ts';

let answer: { status: number; body: string };
let asked = 0;
let server: Server;
let address = '';
beforeEach(async () => {
  asked = 0;
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  server = createServer((_, response) => {
    asked++;
    response.writeHead(answer.status);
    response.end(answer.body);
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  address = `http://127.0.0.1:${(server.address() as AddressInfo).port}/tuning.json`;
});
afterEach(() => {
  vi.restoreAllMocks();
  server.close();
});
const file = (numbers: unknown) => JSON.stringify({ format: 'tuning', formatVersion: 1, name: 'x', numbers });

describe('published numbers', () => {
  it('are read again after a while, but not at every request', async () => {
    const published = new PublishedNumbers(address);
    answer = { status: 200, body: file({ sofa: { speed: 2 } }) };
    await published.refresh(0);
    expect(published.current).toEqual({ sofa: { speed: 2 } });
    answer = { status: 200, body: file({ sofa: { speed: 3 } }) };
    await published.refresh(30);
    expect([published.current, asked]).toEqual([{ sofa: { speed: 2 } }, 1]);
    await published.refresh(61);
    expect(published.current).toEqual({ sofa: { speed: 3 } });
  });

  it('stay as they are when the newer ones cannot be read', async () => {
    const published = new PublishedNumbers(address);
    answer = { status: 200, body: file({ sofa: { speed: 2 } }) };
    await published.refresh(0);
    for (const [i, bad] of [
      { status: 404, body: 'gone' },
      { status: 200, body: '<html>' },
      { status: 200, body: '' },
      { status: 200, body: file({ sofa: { speed: 3, hp: 99999 } }) },
    ].entries()) {
      answer = bad;
      await published.refresh(100 * (i + 1));
      expect(published.current).toEqual({ sofa: { speed: 2 } });
    }
    server.close();
    await published.refresh(1000);
    expect(published.current).toEqual({ sofa: { speed: 2 } });
  });
});
