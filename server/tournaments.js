import { randomInt, randomUUID } from 'node:crypto';
import express from 'express';
import { z } from 'zod';
import { DIFFICULTIES, memoryScore } from '../shared/memory-rules.js';
import { tournamentAuth, walletAddress } from './tournament-auth.js';

const uuid = z.string().uuid();
const rules = z.object({
  name: z.string().trim().min(1).max(100),
  durationMinutes: z.number().int().min(1).max(30 * 24 * 60),
  difficulty: z.enum(['easy', 'medium', 'hard']),
  maxPlayers: z.number().int().min(1).max(1000),
  maxAttempts: z.number().int().min(1).max(20),
  tieBreak: z.enum(['fastest', 'fewest-moves']),
}).strict();

class TournamentError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function requireThat(condition, status, message) {
  if (!condition) throw new TournamentError(status, message);
}

function shuffledDeck(pairCount) {
  const cards = Array.from({ length: pairCount * 2 }, (_, index) => Math.floor(index / 2) + 1);
  for (let i = cards.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [cards[i], cards[j]] = [cards[j], cards[i]];
  }
  return cards;
}

function visibleState(attempt, now) {
  const state = JSON.parse(attempt.state);
  const status = attempt.finished_at !== null ? 'completed' : now >= attempt.deadline ? 'expired' : 'active';
  const hideAt = status === 'active' && state.open.length === 2 && state.hideAt > now ? state.hideAt : null;
  const open = status === 'active' && (state.open.length < 2 || hideAt) ? state.open : [];
  return {
    id: attempt.id,
    version: attempt.version,
    status,
    deadline: attempt.deadline,
    moves: attempt.moves,
    score: attempt.score,
    elapsedMs: attempt.finished_at === null ? null : attempt.finished_at - attempt.started_at,
    hideAt,
    cards: state.deck.map((face, index) => ({
      face: state.matched.includes(index) || open.includes(index) ? face : null,
      matched: state.matched.includes(index),
    })),
  };
}

export function tournamentRouter({ db, origin, organizers = [], clock = Date.now }) {
  const allowedOrigin = new URL(origin);
  if (allowedOrigin.origin !== origin || !['https:', 'http:'].includes(allowedOrigin.protocol)) {
    throw new Error('TOURNAMENT_ORIGIN must be an exact HTTP(S) origin.');
  }
  organizers.forEach((wallet) => walletAddress.parse(wallet));
  db.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS tournaments (
      id TEXT PRIMARY KEY, owner TEXT NOT NULL, name TEXT NOT NULL, difficulty TEXT NOT NULL,
      starts_at INTEGER NOT NULL, ends_at INTEGER NOT NULL, max_players INTEGER NOT NULL,
      max_attempts INTEGER NOT NULL, tie_break TEXT NOT NULL, finalized_at INTEGER, results TEXT
    );
    CREATE TABLE IF NOT EXISTS tournament_players (
      tournament_id TEXT NOT NULL REFERENCES tournaments(id), wallet TEXT NOT NULL,
      PRIMARY KEY (tournament_id, wallet)
    );
    CREATE TABLE IF NOT EXISTS tournament_attempts (
      id TEXT PRIMARY KEY, tournament_id TEXT NOT NULL, wallet TEXT NOT NULL, number INTEGER NOT NULL,
      started_at INTEGER NOT NULL, deadline INTEGER NOT NULL, state TEXT NOT NULL,
      version INTEGER NOT NULL DEFAULT 0, moves INTEGER NOT NULL DEFAULT 0, finished_at INTEGER, score INTEGER,
      UNIQUE (tournament_id, wallet, number),
      FOREIGN KEY (tournament_id, wallet) REFERENCES tournament_players(tournament_id, wallet)
    );
  `);

  function transaction(operation, write = true) {
    db.exec(write ? 'BEGIN IMMEDIATE' : 'BEGIN');
    try {
      const result = operation();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  const playerCount = db.prepare('SELECT count(*) AS count FROM tournament_players WHERE tournament_id = ?');
  const entry = db.prepare('SELECT 1 FROM tournament_players WHERE tournament_id = ? AND wallet = ?');
  const lastAttempt = db.prepare(`
    SELECT * FROM tournament_attempts WHERE tournament_id = ? AND wallet = ? ORDER BY number DESC LIMIT 1
  `);

  function contest(id) {
    const row = db.prepare('SELECT * FROM tournaments WHERE id = ?').get(uuid.parse(id));
    requireThat(row, 404, 'Tournament not found.');
    return row;
  }

  function publicContest(row, now) {
    return {
      id: row.id,
      name: row.name,
      difficulty: row.difficulty,
      startsAt: row.starts_at,
      endsAt: row.ends_at,
      maxPlayers: row.max_players,
      maxAttempts: row.max_attempts,
      tieBreak: row.tie_break,
      playerCount: playerCount.get(row.id).count,
      status: row.finalized_at !== null ? 'finalized' : now >= row.ends_at ? 'closed' : 'open',
    };
  }

  function standings(row) {
    if (row.finalized_at !== null) return JSON.parse(row.results);
    const tieBreakOrder = row.tie_break === 'fastest' ? 'elapsedMs, moves' : 'moves, elapsedMs';
    const scores = db.prepare(`
      SELECT wallet, score, moves, finished_at AS finishedAt, finished_at - started_at AS elapsedMs
      FROM tournament_attempts WHERE tournament_id = ? AND finished_at IS NOT NULL
      ORDER BY score DESC, ${tieBreakOrder}, finishedAt, wallet, number
    `).all(row.id);
    const seen = new Set();
    return scores.filter(({ wallet }) => {
      if (seen.has(wallet)) return false;
      seen.add(wallet);
      return true;
    }).map((score, index) => ({ rank: index + 1, ...score }));
  }

  function canFinalize(row, identity) {
    return Boolean(identity?.organizer && identity.wallet === row.owner);
  }

  const router = express.Router();
  router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (req.method === 'POST' && req.get('Origin') !== origin) {
      return next(new TournamentError(403, 'Request origin is not allowed.'));
    }
    next();
  });
  router.use(express.json({ limit: '2kb' }));
  const requireIdentity = tournamentAuth({ router, db, origin, organizers, clock, transaction, requireThat });

  router.get('/', (_req, res) => {
    res.json(transaction(() => {
      const now = clock();
      return db.prepare('SELECT * FROM tournaments ORDER BY starts_at DESC, id').all().map((row) => publicContest(row, now));
    }, false));
  });

  router.post('/', (req, res) => {
    const identity = requireIdentity(req);
    requireThat(identity.organizer, 403, 'Organizer access is required.');
    const { id, ...config } = rules.extend({ id: uuid }).parse(req.body);
    const created = transaction(() => {
      const now = clock();
      const previous = db.prepare('SELECT * FROM tournaments WHERE id = ?').get(id);
      if (previous) {
        requireThat(previous.owner === identity.wallet && previous.name === config.name &&
          previous.difficulty === config.difficulty && previous.max_players === config.maxPlayers &&
          previous.max_attempts === config.maxAttempts && previous.tie_break === config.tieBreak &&
          previous.ends_at - previous.starts_at === config.durationMinutes * 60_000,
        409, 'Tournament creation request already used.');
        return publicContest(previous, now);
      }
      db.prepare(`
        INSERT INTO tournaments (id, owner, name, difficulty, starts_at, ends_at, max_players, max_attempts, tie_break)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(id, identity.wallet, config.name, config.difficulty, now, now + config.durationMinutes * 60_000,
        config.maxPlayers, config.maxAttempts, config.tieBreak);
      return publicContest(contest(id), now);
    });
    res.status(201).json(created);
  });

  // An absent session can still view public standings. Private data always follows wallet authentication.
  router.get('/:id', (req, res) => {
    const identity = req.get('X-Tournament-Wallet') ? requireIdentity(req) : null;
    res.json(transaction(() => {
      const row = contest(req.params.id);
      const now = clock();
      const attempt = identity ? lastAttempt.get(row.id, identity.wallet) : null;
      return {
        tournament: publicContest(row, now), standings: standings(row), serverNow: now,
        canFinalize: canFinalize(row, identity),
        registered: Boolean(identity && entry.get(row.id, identity.wallet)),
        attemptsUsed: attempt?.number ?? 0,
        attempt: attempt ? visibleState(attempt, now) : null,
      };
    }, false));
  });

  router.post('/:id/join', (req, res) => {
    const { wallet } = requireIdentity(req);
    transaction(() => {
      const row = contest(req.params.id);
      if (entry.get(row.id, wallet)) return;
      requireThat(publicContest(row, clock()).status === 'open', 409, 'Registration is closed.');
      requireThat(playerCount.get(row.id).count < row.max_players, 409, 'The tournament is full.');
      db.prepare('INSERT INTO tournament_players VALUES (?, ?)').run(row.id, wallet);
    });
    res.json({ registered: true });
  });

  router.post('/:id/attempts', (req, res) => {
    const { wallet } = requireIdentity(req);
    const { attemptsUsed } = z.object({ attemptsUsed: z.number().int().min(0).max(20) }).strict().parse(req.body);
    res.json(transaction(() => {
      const row = contest(req.params.id);
      const now = clock();
      requireThat(entry.get(row.id, wallet), 403, 'Join the tournament before starting.');
      const previous = lastAttempt.get(row.id, wallet);
      const used = previous?.number ?? 0;
      if (previous && (attemptsUsed < used || (previous.finished_at === null && now < previous.deadline))) {
        return { attempt: visibleState(previous, now), attemptsUsed: used, serverNow: now };
      }
      requireThat(used === attemptsUsed, 409, 'Refresh the tournament before starting another attempt.');
      requireThat(publicContest(row, now).status === 'open', 409, 'The tournament is closed.');
      requireThat(used < row.max_attempts, 409, 'You have used all of your attempts.');
      const config = DIFFICULTIES[row.difficulty];
      const state = { deck: shuffledDeck(config.cardPairs), matched: [], open: [], hideAt: null };
      db.prepare(`
        INSERT INTO tournament_attempts (id, tournament_id, wallet, number, started_at, deadline, state)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(randomUUID(), row.id, wallet, used + 1, now, Math.min(row.ends_at, now + config.timeLimit * 1000),
        JSON.stringify(state));
      return { attempt: visibleState(lastAttempt.get(row.id, wallet), now), attemptsUsed: used + 1, serverNow: now };
    }));
  });

  router.post('/:id/attempts/:attemptId/flip', (req, res) => {
    const { wallet } = requireIdentity(req);
    const attemptId = uuid.parse(req.params.attemptId);
    const { index, version } = z.object({
      index: z.number().int().min(0).max(23), version: z.number().int().nonnegative(),
    }).strict().parse(req.body);
    res.json(transaction(() => {
      const row = contest(req.params.id);
      const attempt = lastAttempt.get(row.id, wallet);
      const now = clock();
      requireThat(attempt?.id === attemptId, 404, 'Attempt not found.');
      requireThat(attempt.version === version, 409, 'The attempt changed. The board will refresh.');
      requireThat(attempt.finished_at === null && now < attempt.deadline && row.finalized_at === null,
        409, 'This attempt has ended.');
      const state = JSON.parse(attempt.state);
      requireThat(state.hideAt === null || state.hideAt <= now, 409, 'Wait for the unmatched cards to close.');
      if (state.hideAt !== null) {
        state.open = [];
        state.hideAt = null;
      }
      requireThat(index < state.deck.length && !state.matched.includes(index) && !state.open.includes(index),
        400, 'Choose a closed card.');
      state.open.push(index);
      if (state.open.length === 2) {
        attempt.moves++;
        const [first, second] = state.open;
        if (state.deck[first] === state.deck[second]) {
          state.matched.push(first, second);
          state.open = [];
          if (state.matched.length === state.deck.length) {
            attempt.finished_at = now;
            attempt.score = memoryScore(row.difficulty, Math.floor((now - attempt.started_at) / 1000), attempt.moves);
          }
        } else {
          state.hideAt = now + 1000;
        }
      }
      attempt.state = JSON.stringify(state);
      attempt.version++;
      db.prepare(`
        UPDATE tournament_attempts SET state = ?, moves = ?, version = ?, finished_at = ?, score = ? WHERE id = ?
      `).run(attempt.state, attempt.moves, attempt.version, attempt.finished_at, attempt.score, attempt.id);
      return { attempt: visibleState(attempt, now), serverNow: now };
    }));
  });

  router.post('/:id/finalize', (req, res) => {
    const identity = requireIdentity(req);
    res.json(transaction(() => {
      const row = contest(req.params.id);
      const now = clock();
      requireThat(canFinalize(row, identity), 403, 'Only this tournament’s organizer can finalize it.');
      requireThat(now >= row.ends_at, 409, 'The tournament is still open.');
      const results = standings(row);
      if (row.finalized_at === null) {
        db.prepare('UPDATE tournaments SET finalized_at = ?, results = ? WHERE id = ?')
          .run(now, JSON.stringify(results), row.id);
      }
      return { standings: results, finalizedAt: row.finalized_at ?? now };
    }));
  });

  router.use((_req, res) => res.status(404).json({ error: 'Tournament endpoint not found.' }));
  router.use((error, _req, res, _next) => {
    if (error instanceof TournamentError) return res.status(error.status).json({ error: error.message });
    if (error instanceof z.ZodError || error.status === 400 || error.status === 413) {
      return res.status(error.status === 413 ? 413 : 400).json({ error: 'Invalid tournament request.' });
    }
    console.error('Tournament API error:', error);
    return res.status(500).json({ error: 'Tournament service error.' });
  });
  return router;
}
