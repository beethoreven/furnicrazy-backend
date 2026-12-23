import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PublishedNumbers } from '../src/numbers.ts';

let answer: { status: number; body: string };
/** What is found at an address of its own instead. */
let elsewhere: Record<string, string>;
let asked = 0;
let server: Server;
let address = '';
beforeEach(async () => {
  asked = 0;
  elsewhere = {};
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  server = createServer((request, response) => {
    asked++;
    const own = elsewhere[request.url!];
    response.writeHead(own === undefined ? answer.status : 200);
    response.end(own ?? answer.body);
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

  it('are the last good ones even for a server that has just started and finds a mistake in the newest', async () => {
    const origin = new URL(address).origin;
    answer = { status: 200, body: `${file({ sofa: { speed: 4 } })}{"half": ` };
    elsewhere = {
      '/repos/owner/rules/commits?sha=main&path=content/tuning.json&per_page=11': JSON.stringify([{ sha: 'c3' }, { sha: 'c2' }, { sha: 'c1' }]),
      '/owner/rules/c2/content/tuning.json': file({ sofa: { speed: 99 } }),
      '/owner/rules/c1/content/tuning.json': file({ sofa: { speed: 3 } }),
    };
    const published = new PublishedNumbers(`${origin}/owner/rules/main/content/tuning.json`, origin);
    const before = published.mark;
    await published.refresh(0);
    expect(published.current).toEqual({ sofa: { speed: 3 } });
    expect(published.mark).not.toBe(before);
    // Once it has good ones, it does not go through all the versions again.
    const sofar = asked;
    await published.refresh(100);
    expect([published.current, asked - sofar]).toEqual([{ sofa: { speed: 3 } }, 1]);
  });
});
