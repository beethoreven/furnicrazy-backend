import { afterEach, expect, it, vi } from 'vitest';
import { lineTo } from '../src/line.ts';
import { Traffic } from '../src/traffic.ts';

afterEach(() => void vi.useRealTimers());

/** The end of a connection at which `bufferedAmount` bytes wait because the other side takes nothing in. */
const socket = (bufferedAmount = 0) => {
  const it = {
    OPEN: 1 as const,
    readyState: 1 as 0 | 1 | 2 | 3,
    bufferedAmount,
    send: vi.fn(),
    close: vi.fn(() => void (it.readyState = 2)),
    terminate: vi.fn(),
  };
  return it;
};

it('cuts off whoever lets a lot of what is sent to them wait, instead of keeping it', () => {
  const [well, stuck] = [socket(900_000), socket(1_100_000)];
  for (const s of [well, stuck]) lineTo(s, new Traffic(1), 1).send({ t: 'here' });
  expect(well.send).toHaveBeenCalledTimes(1);
  expect(well.terminate).not.toHaveBeenCalled();
  expect(stuck.send).not.toHaveBeenCalled();
  expect(stuck.terminate).toHaveBeenCalledTimes(1);
});

it('says why a connection ends, once, and does not wait for long until the other side lets go', () => {
  vi.useFakeTimers();
  const s = socket();
  const line = lineTo(s, new Traffic(1), 1);
  line.close('busy');
  line.close('bad');
  expect(s.send).toHaveBeenCalledTimes(1);
  expect(s.close).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(900);
  expect(s.terminate).not.toHaveBeenCalled();
  vi.advanceTimersByTime(200);
  expect(s.terminate).toHaveBeenCalledTimes(1);
});
