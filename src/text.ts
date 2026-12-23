/** Control characters, and characters that change the direction of the text around them. */
const UNWANTED = /[\p{Cc}\p{Cs}\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/gu;

export function cleanText(text: string, most: number) {
  const clean = text.normalize('NFC').replace(/\s+/gu, ' ').replace(UNWANTED, '').trim();
  return [...clean].slice(0, most).join('').trim();
}

/** A name nobody else in the room has. */
export function uniqueName(wanted: string, taken: string[], most: number) {
  const base = cleanText(wanted, most) || '玩家';
  if (!taken.includes(base)) return base;
  for (let n = 2; ; n++) {
    const name = `${[...base].slice(0, most - String(n).length).join('')}${n}`;
    if (!taken.includes(name)) return name;
  }
}
