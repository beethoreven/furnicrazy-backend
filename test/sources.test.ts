import { describe, expect, it } from 'vitest';
import { sourceOf, Sources } from '../src/sources.ts';

const from = (address: string) => sourceOf({ 'cf-connecting-ip': address })!;

describe('where requests come from', () => {
  it('is told by the service in front, and by nothing that the other side can write', () => {
    expect(sourceOf({})).toBeNull();
    expect(sourceOf({ 'x-forwarded-for': '203.0.113.7' })).toBeNull();
    expect(from('203.0.113.7')).toEqual({ home: '203.0.113.7', network: '203.0.113.7' });
  });

  it('is the first half of a long address for a household, however it is written', () => {
    expect(from('2001:db8:1:2::9')).toEqual({ home: '2001:db8:1:2', network: '2001:db8:1' });
    const same = ['2001:db8::1', '2001:db8:0:0:1:2:3:4', '2001:0db8:0:0:1::', '2001:db8::'].map((a) => from(a).home);
    expect(new Set(same)).toEqual(new Set(['2001:db8:0:0']));
  });
});

describe('what one source may do', () => {
  const noon = Date.UTC(2026, 0, 1, 12);
  const [one, other] = [from('203.0.113.7'), from('203.0.113.8')];

  it('is to ask so many times a day, whatever others do, and as often again on the next day', () => {
    const sources = new Sources(20);
    const answers = Array.from({ length: 10_001 }, () => sources.mayAsk(one, undefined, noon));
    expect(answers.lastIndexOf(true)).toBe(9999);
    expect(sources.mayAsk(other, undefined, noon)).toBe(true);
    // Whoever looks after the server may ask more often how it is.
    expect(sources.mayAsk(one, 50_000, noon)).toBe(true);
    expect(sources.mayAsk(one, undefined, noon + 86_400_000)).toBe(true);
    // Nowhere known, as in local use.
    for (let i = 0; i < 20_000; i++) sources.mayAsk(null, undefined, noon);
    expect(sources.mayAsk(null, undefined, noon)).toBe(true);
  });

  it('is to have so many connections at once, and a network of homes twice as many', () => {
    const sources = new Sources(2);
    const homes = ['2001:db8:1:1::1', '2001:db8:1:2::1', '2001:db8:1:3::1', '2001:db8:2:1::1'].map(from);
    expect(homes.map((home) => [sources.enter(home), sources.enter(home), sources.enter(home)])).toEqual([
      [true, true, false],
      [true, true, false],
      [false, false, false],
      [true, true, false],
    ]);
    sources.leave(homes[0]!);
    expect(sources.enter(homes[2]!)).toBe(true);
    // A new day forgets nobody who is here.
    sources.mayAsk(homes[1]!, undefined, noon + 86_400_000);
    expect(sources.enter(homes[1]!)).toBe(false);
  });

  it('is to connect and to open rooms only so often in a short time', () => {
    const sources = new Sources(20);
    const count = (ask: () => boolean) => Array.from({ length: 200 }, ask).filter(Boolean).length;
    expect(count(() => sources.mayOpenRoom(one))).toBe(5);
    expect(count(() => sources.mayConnect(one))).toBeLessThan(125);
    expect(count(() => sources.mayConnect(other))).toBeGreaterThanOrEqual(120);
  });
});
