import { createHmac, hkdfSync, timingSafeEqual } from 'node:crypto';
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose';

export interface AccountConfig {
  /** The page's client id at Google. What Google states counts only if it was stated to this page. */
  googleClientId: string;
  /** Addresses that may use the back office. */
  permittedUsers: string[];
  /** Signs the passes; a new one ends every sign-in. */
  sessionSecret: string;
}
export interface Account {
  /** Google's lasting name for the account. */
  sub: string;
  email: string;
}
interface Pass extends Account {
  v: 1;
  /** Seconds since 1970. */
  iat: number;
  exp: number;
}

const GOOGLE_KEYS = createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs'));
const GOOGLE = ['https://accounts.google.com', 'accounts.google.com'];
const PREFIX = 'fcz1.';
const DAY = 86_400;
const LASTS = 180 * DAY;
/** An older pass is replaced while it is in use, so that nobody who comes now and then has to sign in again. */
const RENEWED_AFTER = 30 * DAY;
const SHORTEST_SECRET = 32;

/**
 * Signing in for the back office. Google says once who somebody is; from then on the page shows a pass that this server has
 * signed. Nothing about anybody is stored here, so a single pass cannot be called back. That is why the list of permitted
 * addresses is looked at on every request: whoever is taken off it is out at once, however long the pass would last.
 */
export class Accounts {
  private readonly config: AccountConfig;
  private readonly googleKeys: JWTVerifyGetKey;
  private readonly key: Buffer;
  /** Without all three settings nobody gets in. */
  readonly isSetUp: boolean;

  constructor(config: AccountConfig, googleKeys: JWTVerifyGetKey = GOOGLE_KEYS) {
    this.config = config;
    this.googleKeys = googleKeys;
    this.key = Buffer.from(hkdfSync('sha256', config.sessionSecret, '', 'furnicrazy: pass for the back office', 32));
    this.isSetUp = config.googleClientId !== '' && config.permittedUsers.length > 0 && config.sessionSecret.length >= SHORTEST_SECRET;
  }

  /** Who Google says it is, or null if it does not hold: not signed by Google, for another page, too old, or an address nobody has confirmed. */
  async verify(idToken: string): Promise<Account | null> {
    if (!this.isSetUp) return null;
    try {
      const { payload } = await jwtVerify(idToken, this.googleKeys, { issuer: GOOGLE, audience: this.config.googleClientId, algorithms: ['RS256'] });
      const { sub, email, email_verified: isConfirmed } = payload;
      if (sub && typeof email === 'string' && isConfirmed === true) return { sub, email };
      console.warn('sign-in refused: the address is not confirmed');
    } catch (error) {
      // Only what kind of mistake it was, and in which field: nothing of what was sent.
      const { code, claim } = error as { code?: unknown; claim?: unknown };
      console.warn(`sign-in refused: ${typeof code === 'string' ? code : 'keys not read'}${typeof claim === 'string' ? ` (${claim})` : ''}`);
    }
    return null;
  }

  permits = ({ email }: Account) => this.config.permittedUsers.includes(email.toLowerCase());

  issue({ sub, email }: Account, now = Date.now() / 1000): string {
    const pass: Pass = { v: 1, sub, email, iat: Math.floor(now), exp: Math.floor(now) + LASTS };
    const body = Buffer.from(JSON.stringify(pass)).toString('base64url');
    return `${PREFIX}${body}.${this.sign(body)}`;
  }

  /** Whose pass the header of a request carries, or null if it carries none that this server has signed and that still lasts. */
  read(header: string | undefined, now = Date.now() / 1000): { account: Account; isOld: boolean } | null {
    const [, body, signature] = /^Bearer fcz1\.([\w-]+)\.([\w-]+)$/.exec(header ?? '') ?? [];
    if (!this.isSetUp || !body || !signature) return null;
    const [given, right] = [Buffer.from(signature), Buffer.from(this.sign(body))];
    if (given.length !== right.length || !timingSafeEqual(given, right)) return null;
    // Signed, so it is what `issue` has written.
    const { sub, email, iat, exp } = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as Pass;
    return exp > now ? { account: { sub, email }, isOld: now - iat > RENEWED_AFTER } : null;
  }

  private sign = (body: string) => createHmac('sha256', this.key).update(body).digest('base64url');
}
