import type { AddressInfo } from 'node:net';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWTPayload } from 'jose';
import { beforeAll, describe, expect, it } from 'vitest';
import { Accounts, type AccountConfig } from '../src/accounts.ts';
import { startServer } from '../src/server.ts';

const page = 'http://localhost:5173';
const client = 'page.apps.example';
const owner = { sub: '1', email: 'Owner@example.com' };
const config: AccountConfig = { googleClientId: client, permittedUsers: ['owner@example.com'], sessionSecret: 'x'.repeat(40) };
const DAY = 86_400;

/** Google as far as it matters here: it signs what it states about somebody. */
const google = await generateKeyPair('RS256');
const keys = createLocalJWKSet({ keys: [{ ...(await exportJWK(google.publicKey)), kid: 'k', alg: 'RS256' }] });
const states = (claims: JWTPayload = {}, { issuer = 'https://accounts.google.com', audience = client, until = '1h', by = google.privateKey } = {}) =>
  new SignJWT({ email: owner.email, email_verified: true, ...claims })
    .setProtectedHeader({ alg: 'RS256', kid: 'k' })
    .setSubject(owner.sub)
    .setIssuedAt()
    .setIssuer(issuer)
    .setAudience(audience)
    .setExpirationTime(until)
    .sign(by);

describe('what Google states', () => {
  const accounts = new Accounts(config, keys);
  it('counts when Google has signed it for this page', async () => {
    expect(await accounts.verify(await states())).toEqual(owner);
    expect(await accounts.verify(await states({}, { issuer: 'accounts.google.com' }))).toEqual(owner);
  });

  it('does not count otherwise', async () => {
    const stranger = await generateKeyPair('RS256');
    const wrong = {
      'for another page': await states({}, { audience: 'other.apps.example' }),
      'by somebody else': await states({}, { issuer: 'https://accounts.example.com' }),
      'signed by somebody else': await states({}, { by: stranger.privateKey }),
      'too old': await states({}, { until: '-1m' }),
      'about an address nobody has confirmed': await states({ email_verified: false }),
      'without an address': await states({ email: undefined }),
      nonsense: 'abc.def.ghi',
      nothing: '',
    };
    for (const [what, token] of Object.entries(wrong)) expect(await accounts.verify(token), what).toBeNull();
  });

  it('is asked for only when everything is set up', async () => {
    for (const missing of [{ googleClientId: '' }, { permittedUsers: [] }, { sessionSecret: '' }, { sessionSecret: 'short' }]) {
      const unready = new Accounts({ ...config, ...missing }, keys);
      expect(unready.isSetUp).toBe(false);
      expect(await unready.verify(await states())).toBeNull();
      expect(unready.read(`Bearer ${unready.issue(owner)}`)).toBeNull();
    }
  });
});

describe('a pass', () => {
  const accounts = new Accounts(config, keys);
  const header = `Bearer ${accounts.issue(owner)}`;
  it('says whose it is, whatever their address looks like', () => {
    expect(accounts.read(header)).toEqual({ account: owner, isOld: false });
    expect(accounts.permits(owner)).toBe(true);
    expect(accounts.permits({ sub: '2', email: 'other@example.com' })).toBe(false);
  });

  it('is refused if anything about it was changed, or if another secret has signed it', () => {
    const [, body, signature] = header.split('.');
    const forged = Buffer.from(JSON.stringify({ v: 1, sub: '2', email: 'owner@example.com', iat: 0, exp: 9e9 })).toString('base64url');
    const other = new Accounts({ ...config, sessionSecret: 'y'.repeat(40) }, keys);
    for (const wrong of [undefined, '', 'Bearer ', 'Bearer abc', header.slice(0, -2), `Bearer fcz1.${forged}.${signature}`, `Bearer fcz1.${body}.`, `Bearer ${other.issue(owner)}`]) {
      expect(accounts.read(wrong), wrong).toBeNull();
    } // prettier-ignore
  });

  it('lasts half a year, and is known to be old after a month', () => {
    const now = Date.now() / 1000;
    expect(accounts.read(header, now + 29 * DAY)).toMatchObject({ isOld: false });
    expect(accounts.read(header, now + 31 * DAY)).toMatchObject({ isOld: true });
    expect(accounts.read(header, now + 179 * DAY)).toMatchObject({ isOld: true });
    expect(accounts.read(header, now + 181 * DAY)).toBeNull();
  });
});

describe('the server', () => {
  const start = async (accounts: Accounts) => {
    const server = startServer(
      { port: 0, origins: [page], maxMatches: 2, maxPerAddress: 20, maxDailyMegabytes: 1000, maxConnections: 20, numbersAddress: '', accounts: config },
      accounts,
    );
    await new Promise((done) => server.http.once('listening', done));
    const ask = async (path: string, init: RequestInit = {}, origin = page) => {
      const response = await fetch(`http://127.0.0.1:${(server.http.address() as AddressInfo).port}${path}`, {
        ...init,
        headers: { origin, ...(init.headers as Record<string, string>) },
      });
      const body = (await response.json()) as Record<string, unknown>;
      return [response.status, body] as const;
    };
    return { server, ask, logIn: (id_token: unknown) => ask('/auth/login', { method: 'POST', body: JSON.stringify({ id_token }) }) };
  };
  let mine: Awaited<ReturnType<typeof start>>;
  beforeAll(async () => {
    mine = await start(new Accounts(config, keys));
    return () => mine.server.stop();
  });

  it('takes what Google states once and gives a pass for it, but only to permitted accounts', async () => {
    const [status, body] = await mine.logIn(await states());
    expect([status, body]).toEqual([200, { session_token: expect.stringMatching(/^fcz1\./), email: owner.email, is_admin: true }]);
    const authorization = `Bearer ${body.session_token}`;
    expect(await mine.ask('/auth/status', { headers: { authorization } })).toEqual([200, { authorized: true, is_admin: true, email: owner.email }]);
    expect(await mine.logIn(await states({ email: 'stranger@example.com' }))).toEqual([403, { authorized: false, email: 'stranger@example.com' }]);
    // What Google states is no pass.
    expect((await mine.ask('/auth/status', { headers: { authorization: `Bearer ${await states()}` } }))[0]).toBe(401);
  });

  it('refuses nonsense without falling over', async () => {
    for (const wrong of ['abc', '', 5, null, undefined]) expect((await mine.logIn(wrong))[0]).toBe(401);
    for (const body of ['{', '[]', 'null', 'x'.repeat(9000)]) expect((await mine.ask('/auth/login', { method: 'POST', body }))[0]).toBe(401);
    for (const authorization of ['', 'Bearer', 'Bearer x', 'Basic abc']) expect((await mine.ask('/auth/status', { headers: { authorization } }))[0]).toBe(401);
    expect((await mine.ask('/auth/status', {}, 'https://elsewhere.example'))[0]).toBe(404);
    expect((await mine.ask('/auth/login'))[0]).toBe(404);
  });

  it('renews an old pass while it is in use', async () => {
    const accounts = new Accounts(config, keys);
    const old = accounts.issue(owner, Date.now() / 1000 - 40 * DAY);
    const [, body] = await mine.ask('/auth/status', { headers: { authorization: `Bearer ${old}` } });
    expect(body.session_token).not.toBe(old);
    expect(accounts.read(`Bearer ${body.session_token}`)).toMatchObject({ isOld: false });
  });

  it('shuts out at once whoever is no longer permitted, however long their pass lasts', async () => {
    const pass = new Accounts(config, keys).issue(owner);
    const later = await start(new Accounts({ ...config, permittedUsers: ['somebody.else@example.com'] }, keys));
    const [status, body] = await later.ask('/auth/status', { headers: { authorization: `Bearer ${pass}` } });
    expect([status, body.authorized]).toEqual([200, false]);
    await later.server.stop();
  });

  it('lets nobody in as long as it is not set up, and says so', async () => {
    const bare = await start(new Accounts({ ...config, sessionSecret: '' }, keys));
    expect((await bare.logIn(await states()))[0]).toBe(503);
    expect((await bare.ask('/health'))[1]).toMatchObject({ signIn: false, followsNumbers: false });
    expect((await mine.ask('/health'))[1]).toMatchObject({ signIn: true });
    await bare.server.stop();
  });
});
