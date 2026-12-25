import { CORE_VERSION, PROTOCOL, type ClientMessage } from 'furnicrazy-core/protocol';
import { Packr } from 'msgpackr';
import { describe, expect, it } from 'vitest';
import { unpack } from '../src/unpack.ts';

const packr = new Packr({ useRecords: false });
/** As the page builds them: whatever has no value is still named. */
const messages: ClientMessage[] = [
  { t: 'hello', protocol: PROTOCOL, core: CORE_VERSION, name: '小明 🛋️', room: undefined, seat: undefined },
  { t: 'hello', protocol: PROTOCOL, core: CORE_VERSION, name: '', room: 'ABCDE', seat: 'f'.repeat(32) },
  { t: 'pick', kind: 'sofa' },
  { t: 'ready', on: true },
  { t: 'ready', on: false },
  { t: 'setting', id: 'house', value: 'hot_spring_inn' },
  { t: 'slot', at: 7, computer: true },
  { t: 'remove', player: 70_000 },
  { t: 'start' },
  { t: 'chat', text: '你好'.repeat(200) },
  { t: 'chat', text: 'x'.repeat(300) },
  { t: 'in', seq: 1, mx: 0, my: -1, press: undefined, use: undefined },
  { t: 'in', seq: 200, mx: 1, my: -0.7071067811865476, press: 'jump', use: true },
  { t: 'in', seq: 21_600, mx: -0.25, my: 1e-7 },
  { t: 'in', seq: 4_000_000_000, mx: 0, my: 0 },
];

describe('reading messages', () => {
  it('finds in every message of a client what was put into it', () => {
    for (const message of messages) {
      const data = packr.pack(message);
      expect(unpack(data), message.t).toEqual(packr.unpack(data));
      expect(unpack(data), message.t).toEqual(message);
    }
    for (const n of [-1, -32, -33, -129, -40_000]) expect(unpack(packr.pack({ n }))).toEqual({ n });
  });

  it('reads nothing but a single row of plain fields', () => {
    const others: unknown[] = [null, 7, 'text', [1, 2], { list: [1] }, { inner: { a: 1 } }, { none: null }, { big: 2n ** 60n }, { when: new Date(0) }, { data: Buffer.from('x') }]; // prettier-ignore
    for (const other of others) expect(unpack(packr.pack(other)), String(other)).toBeUndefined();
    expect(unpack(packr.pack(Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`f${i}`, i]))))).toBeUndefined();
  });

  it('reads nothing that is longer or shorter than it says', () => {
    const bytes = (...list: number[]) => Buffer.from(list);
    const whole = packr.pack({ t: 'start' });
    expect(unpack(Buffer.alloc(0))).toBeUndefined();
    expect(unpack(Buffer.concat([whole, bytes(0)]))).toBeUndefined();
    for (let length = 1; length < whole.length; length++) expect(unpack(whole.subarray(0, length)), `${length} bytes`).toBeUndefined();
    // Sixty-five thousand fields, a text of as many letters, and a field that is named by a number.
    for (const odd of [bytes(0xde, 0xff, 0xff), bytes(0x81, 0xa1, 0x74, 0xda, 0xff, 0xff, 0x61), bytes(0x81, 0x01, 0x01)]) expect(unpack(odd)).toBeUndefined();
  });
});
