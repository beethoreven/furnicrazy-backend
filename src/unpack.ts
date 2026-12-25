/** No message of a client has more fields. */
const MOST_FIELDS = 8;

/**
 * Reads what a client has sent, in MessagePack. Messages of clients are a single row of named fields with text, a number, yes
 * or no in each, so nothing else is read: no lists, nothing within something else, no extensions. That way a message never
 * takes up more memory than it is long, whatever it claims to be. Undefined if it is anything else.
 */
export function unpack(data: Buffer): Record<string, unknown> | undefined {
  try {
    return read(data);
  } catch {
    return undefined;
  }
}

function read(data: Buffer): Record<string, unknown> {
  let at = 0;
  /** Steps over so many bytes, and says where they begin. */
  const skip = (bytes: number) => {
    at += bytes;
    if (at > data.length) throw new RangeError('shorter than it says');
    return at - bytes;
  };
  const text = (bytes: number) => {
    const from = skip(bytes);
    return data.toString('utf8', from, at);
  };
  const value = () => {
    const kind = data[skip(1)]!;
    if (kind < 0x80) return kind;
    if (kind >= 0xa0 && kind < 0xc0) return text(kind - 0xa0);
    if (kind >= 0xe0) return kind - 0x100;
    switch (kind) {
      case 0xc2:
        return false;
      case 0xc3:
        return true;
      case 0xca:
        return data.readFloatBE(skip(4));
      case 0xcb:
        return data.readDoubleBE(skip(8));
      case 0xcc:
        return data.readUInt8(skip(1));
      case 0xcd:
        return data.readUInt16BE(skip(2));
      case 0xce:
        return data.readUInt32BE(skip(4));
      case 0xd0:
        return data.readInt8(skip(1));
      case 0xd1:
        return data.readInt16BE(skip(2));
      case 0xd2:
        return data.readInt32BE(skip(4));
      case 0xd9:
        return text(data.readUInt8(skip(1)));
      case 0xda:
        return text(data.readUInt16BE(skip(2)));
      case 0xd4:
        // How a field is written that is there, but has no value.
        if (data.readUInt16BE(skip(2)) === 0) return undefined;
    }
    throw new TypeError('not something that is in messages');
  };

  const kind = data[skip(1)]!;
  const count = kind >> 4 === 8 ? kind & 15 : kind === 0xde ? data.readUInt16BE(skip(2)) : Infinity;
  if (count > MOST_FIELDS) throw new TypeError('not a message');
  const fields: [string, unknown][] = [];
  for (let i = 0; i < count; i++) {
    const name = value();
    if (typeof name !== 'string') throw new TypeError('a field without a name');
    fields.push([name, value()]);
  }
  if (at !== data.length) throw new RangeError('longer than it says');
  return Object.fromEntries(fields);
}
