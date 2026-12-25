import { EventEmitter } from 'node:events';
import { expect, it } from 'vitest';
import { Limiter } from '../src/limiter.ts';
import { Traffic } from '../src/traffic.ts';

const noon = Date.UTC(2026, 0, 1, 12);

it('counts what is sent in a day, lets matches come to their end, and begins again the next day', () => {
  const traffic = new Traffic(1);
  const now = () => [traffic.isUsedUp(noon), traffic.isOver(noon)];
  traffic.add(999_999, noon);
  expect(now()).toEqual([false, false]);
  traffic.add(1, noon);
  expect(now()).toEqual([true, false]);
  traffic.add(99_999, noon);
  expect(now()).toEqual([true, false]);
  traffic.add(1, noon);
  expect(now()).toEqual([true, true]);
  expect([traffic.isUsedUp(noon + 86_400_000), traffic.isOver(noon + 86_400_000)]).toEqual([false, false]);
});

it('counts whatever leaves through a connection, also when it has been closed meanwhile', () => {
  const traffic = new Traffic(1);
  const [stays, goes] = [0, 1].map(() => Object.assign(new EventEmitter(), { bytesWritten: 0 }));
  for (const socket of [stays!, goes!]) traffic.watch(socket);
  stays!.bytesWritten = 600_000;
  traffic.update();
  traffic.update();
  expect(traffic.isUsedUp()).toBe(false);
  goes!.bytesWritten = 400_000;
  goes!.emit('close');
  expect(traffic.isUsedUp()).toBe(true);
});

it('a limiter can also be told what has been used already, by a clock of its own', () => {
  const limiter = new Limiter(100, 0.1);
  limiter.charge(150, 0);
  expect(limiter.left(0)).toBe(-50);
  expect(limiter.take(5000)).toBe(false);
  expect(limiter.left(6000)).toBeCloseTo(10);
  expect(limiter.left(60_000)).toBe(100);
});
