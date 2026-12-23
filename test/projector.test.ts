import type { SeenBody } from 'furnicrazy-core';
import { describe, expect, it } from 'vitest';
import { Projector } from '../src/projector.ts';

const body = (key: number, x = 1): SeenBody => ({ key, kind: 'pouf', x, y: 2, z: 0, facing: 0 });

describe('what a viewer is told', () => {
  it('never contains the key of the server', () => {
    const { on } = new Projector().update([body(7)], 0, 30);
    expect(on).toHaveLength(1);
    expect(on[0]).not.toHaveProperty('key');
  });

  it('names the same body differently to different viewers', () => {
    const ids = Array.from({ length: 40 }, () => new Projector().update([body(7)], 0, 30).on[0]!.id);
    expect(new Set(ids).size).toBeGreaterThan(35);
  });

  it('is only what changed', () => {
    const p = new Projector();
    const first = p.update([body(1), body(2)], 0, 30).on;
    expect(p.update([body(1), body(2)], 1, 30)).toEqual({ on: [], off: [] });
    const moved = p.update([body(1), body(2, 1.5)], 2, 30).on;
    expect(moved).toHaveLength(1);
    expect(first.map((b) => b.id)).toContain(moved[0]!.id);
  });

  it('keeps an id over a flicker, but not once the body was really gone', () => {
    const p = new Projector();
    const { id } = p.update([body(1)], 0, 30).on[0]!;
    expect(p.update([], 2, 30).off).toEqual([]);
    expect(p.update([body(1, 3)], 4, 30).on[0]!.id).toBe(id);
    p.update([], 6, 30);
    expect(p.update([], 12, 30).off).toEqual([id]);
    let same = 0;
    for (let i = 0; i < 50; i++) {
      const tick = 100 + i * 100;
      const again = p.update([body(1)], tick, 30).on[0]!.id;
      if (again === id) same++;
      p.update([], tick + 1, 30);
      p.update([], tick + 20, 30);
    }
    expect(same).toBeLessThan(3);
  });
});
