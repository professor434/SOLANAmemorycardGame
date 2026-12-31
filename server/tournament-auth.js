import { createHash, createPublicKey, randomBytes, verify } from 'node:crypto';
import bs58 from 'bs58';
import { z } from 'zod';

export const walletAddress = z.string().refine((value) => (
  /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value) && bs58.decode(value).length === 32
));

const signatureFormat = z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{64,88}$/);
const challengeLifetime = 5 * 60_000;
const sessionLifetime = 24 * 60 * 60_000;
const publicKeyPrefix = Buffer.from('302a300506032b6570032100', 'hex');

function nonce() {
  return randomBytes(32).toString('base64url');
}

function tokenHash(token) {
  return createHash('sha256').update(token).digest('hex');
}

function signInMessage(origin, wallet, challenge) {
  return `Thronos Memory tournament sign-in\nOrigin: ${origin}\nWallet: ${wallet}\nNonce: ${challenge.nonce}\nExpires: ${new Date(challenge.expires_at).toISOString()}`;
}

export function tournamentAuth({ router, db, origin, organizers, clock, transaction, requireThat }) {
  const secure = origin.startsWith('https://');
  const cookieName = secure ? '__Host-thronos_memory' : 'thronos_memory';
  const cookieOptions = { httpOnly: true, sameSite: 'strict', secure, path: '/' };
  const organizerWallets = new Set(organizers);

  db.exec(`
    CREATE TABLE IF NOT EXISTS tournament_challenges (
      wallet TEXT PRIMARY KEY, nonce TEXT NOT NULL, expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS tournament_sessions (
      token_hash TEXT PRIMARY KEY, wallet TEXT NOT NULL, expires_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS tournament_session_expiry ON tournament_sessions(expires_at);
    CREATE INDEX IF NOT EXISTS tournament_challenge_expiry ON tournament_challenges(expires_at);
  `);

  function sessionToken(req) {
    const cookie = (req.headers.cookie ?? '').split(';').map((part) => part.trim())
      .find((part) => part.startsWith(`${cookieName}=`));
    const token = cookie?.slice(cookieName.length + 1);
    return token && /^[A-Za-z0-9_-]{43}$/.test(token) ? token : null;
  }

  function identity(req) {
    const token = sessionToken(req);
    if (!token) return null;
    const session = db.prepare(`
      SELECT wallet FROM tournament_sessions WHERE token_hash = ? AND expires_at > ?
    `).get(tokenHash(token), clock());
    // Bind private requests to the wallet currently selected by the UI.
    if (!session || session.wallet !== req.get('X-Tournament-Wallet')) return null;
    return { wallet: session.wallet, organizer: organizerWallets.has(session.wallet) };
  }

  router.get('/session', (req, res) => res.json(identity(req)));

  router.post('/session/challenge', (req, res) => {
    const { wallet } = z.object({ wallet: walletAddress }).strict().parse(req.body);
    const challenge = transaction(() => {
      const now = clock();
      db.prepare('DELETE FROM tournament_challenges WHERE expires_at <= ?').run(now);
      db.prepare(`
        INSERT OR IGNORE INTO tournament_challenges (wallet, nonce, expires_at) VALUES (?, ?, ?)
      `).run(wallet, nonce(), now + challengeLifetime);
      return db.prepare('SELECT nonce, expires_at FROM tournament_challenges WHERE wallet = ?').get(wallet);
    });
    res.json({ message: signInMessage(origin, wallet, challenge) });
  });

  router.post('/session', (req, res) => {
    const { wallet, signature } = z.object({ wallet: walletAddress, signature: signatureFormat })
      .strict().parse(req.body);
    const challenge = db.prepare('SELECT nonce, expires_at FROM tournament_challenges WHERE wallet = ?').get(wallet);
    requireThat(challenge && challenge.expires_at > clock(), 401, 'Request a fresh sign-in challenge.');
    const key = createPublicKey({
      key: Buffer.concat([publicKeyPrefix, bs58.decode(wallet)]), format: 'der', type: 'spki',
    });
    const proof = bs58.decode(signature);
    requireThat(proof.length === 64 && verify(null, Buffer.from(signInMessage(origin, wallet, challenge)), key, proof),
      401, 'Wallet signature could not be verified.');
    const token = nonce();
    transaction(() => {
      const now = clock();
      const consumed = db.prepare(`
        DELETE FROM tournament_challenges WHERE wallet = ? AND nonce = ? AND expires_at > ?
      `).run(wallet, challenge.nonce, now);
      requireThat(consumed.changes === 1, 401, 'Request a fresh sign-in challenge.');
      db.prepare('DELETE FROM tournament_sessions WHERE expires_at <= ?').run(now);
      const previous = sessionToken(req);
      if (previous) db.prepare('DELETE FROM tournament_sessions WHERE token_hash = ?').run(tokenHash(previous));
      db.prepare('INSERT INTO tournament_sessions VALUES (?, ?, ?)').run(tokenHash(token), wallet, now + sessionLifetime);
    });
    res.cookie(cookieName, token, { ...cookieOptions, maxAge: sessionLifetime });
    res.json({ wallet, organizer: organizerWallets.has(wallet) });
  });

  return function requireIdentity(req) {
    const player = identity(req);
    requireThat(player, 401, 'Sign in with your Solana wallet.');
    return player;
  };
}
