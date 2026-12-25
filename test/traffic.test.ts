import { expect, it } from 'vitest';
import { Traffic } from '../src/traffic.ts';

it('counts what is sent in a day, and begins again the next day', () => {
  const traffic = new Traffic(1);
  const noon = Date.UTC(2026, 0, 1, 12);
  traffic.add(999_999, noon);
  expect(traffic.isUsedUp(noon)).toBe(false);
  traffic.add(1, noon);
  expect(traffic.isUsedUp(noon)).toBe(true);
  expect(traffic.isUsedUp(noon + 86_400_000)).toBe(false);
});
