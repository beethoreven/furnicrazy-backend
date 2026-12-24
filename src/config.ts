const list = (text: string | undefined, fallback: string) =>
  (text ?? fallback)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
const count = (text: string | undefined, fallback: number) => {
  const n = Number(text);
  return Number.isInteger(n) && n > 0 ? n : fallback;
};

export const config = {
  port: count(process.env.PORT, 8080),
  /** Pages that may connect. */
  origins: list(process.env.ALLOWED_ORIGINS, 'http://localhost:5173,http://127.0.0.1:5173,http://localhost:4173'),
  /** Matches at the same time; rooms in which nobody plays cost next to nothing. */
  maxMatches: count(process.env.MAX_MATCHES, 2),
  maxConnections: count(process.env.MAX_CONNECTIONS, 100),
  /** Where newer published numbers can be read; without it those that came with the program are used. */
  numbersAddress: process.env.NUMBERS_URL ?? '',
};
export type Config = typeof config;
