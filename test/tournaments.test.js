import assert from 'node:assert/strict';
import { generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import bs58 from 'bs58';
import express from 'express';
import { tournamentRouter } from '../server/tournaments.js';

const origin = 'http://localhost:5173';

function newWallet() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const address = bs58.encode(publicKey.export({ format: 'der', type: 'spki' }).subarray(-32));
  return { address, sign: (message) => bs58.encode(sign(null, Buffer.from(message), privateKey)) };
}

async function setup(t, organizer, extraOrganizer) {
  const directory = await mkdtemp(join(tmpdir(), 'memory-contest-'));
  let db, server, base;
  let now = 1_800_000_000_000;

  function stop() {
    if (!server) return Promise.resolve();
    return new Promise((resolve, reject) => server.close((error) => {
      if (error) return reject(error);
      db.close();
      server = null;
      resolve();
    }));
  }

  async function restart() {
    await stop();
    db = new DatabaseSync(join(directory, 'memory.sqlite'));
    const app = express();
    app.use('/api/tournaments', tournamentRouter({
      db, origin, organizers: [organizer, extraOrganizer].filter(Boolean), clock: () => now,
    }));
    await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
    base = `http://127.0.0.1:${server.address().port}/api/tournaments`;
  }

  t.after(async () => {
    await stop();
    await rm(directory, { recursive: true, force: true });
  });
  await restart();
  return {
    restart,
    get db() { return db; },
    get now() { return now; },
    advance: (milliseconds) => { now += milliseconds; },
    client(wallet) {
      let cookie;
      async function request(path, { body, expected = 200, requestOrigin = origin, walletHeader = wallet?.address } = {}) {
        const headers = {};
        if (body) {
          headers['Content-Type'] = 'application/json';
          headers.Origin = requestOrigin;
        }
        if (cookie) headers.Cookie = cookie;
        if (walletHeader) headers['X-Tournament-Wallet'] = walletHeader;
        const response = await fetch(base + path, { method: body ? 'POST' : 'GET', headers, body: body && JSON.stringify(body) });
        const data = await response.json();
        if (Array.isArray(expected)) assert.ok(expected.includes(response.status), JSON.stringify(data));
        else assert.equal(response.status, expected, JSON.stringify(data));
        const setCookie = response.headers.get('Set-Cookie');
        if (setCookie) {
          assert.match(setCookie, /HttpOnly; SameSite=Strict/);
          cookie = setCookie.split(';')[0];
        }
        return data;
      }
      async function login() {
        const { message } = await request('/session/challenge', { body: { wallet: wallet.address } });
        const body = { wallet: wallet.address, signature: wallet.sign(message) };
        const identity = await request('/session', { body });
        return { identity, body };
      }
      return { request, login };
    },
  };
}

const defaults = { name: 'Thronos January', difficulty: 'easy', durationMinutes: 2, maxPlayers: 2, maxAttempts: 1, tieBreak: 'fastest' };

// Play from the same masked views available to a real client.
async function solve(container, client, id, attempt, known = new Map()) {
  const flipPath = `/${id}/attempts/${attempt.id}/flip`;
  while (attempt.status === 'active') {
    attempt.cards.forEach(({ face }, index) => {
      if (face !== null) known.set(index, face);
    });
    if (attempt.hideAt) container.advance(Math.max(0, attempt.hideAt - container.now));
    const closed = attempt.cards.map((_card, index) => index).filter((index) => !attempt.cards[index].matched);
    const open = attempt.hideAt ? -1 : closed.find((index) => attempt.cards[index].face !== null) ?? -1;
    const available = closed.filter((index) => index !== open);
    const knownMatch = open === -1 ? undefined : available.find((i) => known.get(i) === known.get(open));
    const knownPair = open === -1 ? available.find((i) => known.has(i) &&
      available.some((j) => j !== i && known.get(j) === known.get(i))) : undefined;
    const index = knownMatch ?? knownPair ?? available.find((i) => !known.has(i)) ?? available[0];
    ({ attempt } = await client.request(flipPath, { body: { index, version: attempt.version } }));
  }
  return attempt;
}

test('wallet-authenticated contest survives a database restart and finalizes immutable results', async (t) => {
  const orgWallet = newWallet();
  const secondWallet = newWallet();
  const thirdWallet = newWallet();
  const otherOrganizerWallet = newWallet();
  const game = await setup(t, orgWallet.address, otherOrganizerWallet.address);
  const org = game.client(orgWallet);
  const second = game.client(secondWallet);
  const third = game.client(thirdWallet);
  const anotherOrganizer = game.client(otherOrganizerWallet);
  const publicClient = game.client();
  const secondLogin = await second.login();
  await third.login();
  await anotherOrganizer.login();
  assert.equal(secondLogin.identity.organizer, false);
  assert.equal((await org.login()).identity.organizer, true);
  await second.request('/session', { body: secondLogin.body, expected: 401 });
  assert.equal(await org.request('/session', { walletHeader: secondWallet.address }), null);
  const { message } = await org.request('/session/challenge', { body: { wallet: orgWallet.address } });
  await org.request('/session', { body: { wallet: orgWallet.address, signature: secondWallet.sign(message) }, expected: 401 });

  const body = { ...defaults, id: randomUUID() };
  await second.request('', { body, expected: 403 });
  await org.request('', { body: { ...body, maxAttempts: 0 }, expected: 400 });
  await org.request('', { body, expected: 403, requestOrigin: 'https://other.example' });
  const contest = await org.request('', { body, expected: 201 });
  const path = `/${contest.id}`;
  assert.deepEqual(await org.request('', { body, expected: 201 }), contest);
  await org.request(path + '/finalize', { body: {}, expected: 409 });
  await org.request(path + '/attempts', { body: { attemptsUsed: 0 }, expected: 403 });
  await publicClient.request(path + '/join', { body: {}, expected: 401 });
  await Promise.all([org.request(path + '/join', { body: {} }), second.request(path + '/join', { body: {} })]);
  await third.request(path + '/join', { body: {}, expected: 409 });
  await org.request(path + '/join', { body: {} });

  const starts = await Promise.all(Array.from({ length: 2 }, () => org.request(path + '/attempts', { body: { attemptsUsed: 0 } })));
  assert.deepEqual(starts[0], starts[1]);
  const original = starts[0].attempt;
  assert.equal(original.deadline, contest.endsAt);
  assert.equal(original.cards.length, 12);
  assert.ok(original.cards.every((card) => card.face === null));
  const flipPath = `${path}/attempts/${original.id}/flip`;
  await second.request(flipPath, { body: { index: 0, version: 0 }, expected: 404 });
  await org.request(flipPath, { body: { index: 0, version: 0, score: 10000 }, expected: 400 });
  await org.request(flipPath, { body: { index: 12, version: 0 }, expected: 400 });
  const { attempt: first } = await org.request(flipPath, { body: { index: 0, version: 0 } });
  assert.deepEqual(first.cards.filter((card) => card.face !== null), [first.cards[0]]);
  await org.request(flipPath, { body: { index: 1, version: 0 }, expected: 409 });
  await org.request(flipPath, { body: { index: 0, version: 1 }, expected: 400 });
  const { attempt: pair } = await org.request(flipPath, { body: { index: 1, version: 1 } });
  assert.equal(pair.moves, 1);
  const known = new Map(pair.cards.flatMap(({ face }, index) => face === null ? [] : [[index, face]]));
  // Reopen the same on-disk database, with a new Express server and independent client cookies.
  await game.restart();
  assert.equal((await org.request(path)).registered, true);
  assert.deepEqual((await org.request(path)).attempt, pair);
  assert.equal((await second.request(path)).attempt, null);
  assert.equal((await publicClient.request(path)).attempt, null);
  if (pair.hideAt) {
    await org.request(flipPath, { body: { index: 2, version: 2 }, expected: 409 });
    game.advance(1000);
    assert.ok((await org.request(path)).attempt.cards.every((card) => card.face === null));
  }
  game.advance(1500);
  const highScore = await solve(game, org, contest.id, (await org.request(path)).attempt, known);
  assert.equal(highScore.status, 'completed');
  assert.equal(highScore.score, 600 + (120 - Math.floor(highScore.elapsedMs / 1000)) * 10 + Math.max(0, 18 - highScore.moves) * 50);
  assert.deepEqual((await org.request(path + '/attempts', { body: { attemptsUsed: 0 } })).attempt, highScore);
  await org.request(path + '/attempts', { body: { attemptsUsed: 1 }, expected: 409 });
  const { attempt: secondStart } = await second.request(path + '/attempts', { body: { attemptsUsed: 0 } });
  game.advance(35000);
  const secondScore = await solve(game, second, contest.id, secondStart);
  assert.equal(secondScore.status, 'completed');
  const standings = (await publicClient.request(path)).standings;
  assert.equal(standings.length, 2);
  assert.deepEqual(standings.map((row) => row.score), [highScore.score, secondScore.score].sort((a, b) => b - a));
  assert.deepEqual(standings.map(({ rank }) => rank), [1, 2]);
  game.advance(contest.endsAt - game.now);
  await second.request(path + '/finalize', { body: {}, expected: 403 });
  await anotherOrganizer.request(path + '/finalize', { body: {}, expected: 403 });
  const finalized = await org.request(path + '/finalize', { body: {} });
  assert.deepEqual(finalized.standings, standings);
  await game.restart();
  game.advance(1000);
  assert.deepEqual(await org.request(path + '/finalize', { body: {} }), finalized);
  assert.equal((await publicClient.request(path)).tournament.status, 'finalized');
  assert.deepEqual((await second.request(path)).standings, standings);
});

test('server enforces the contest deadline, validates wallet input and caps concurrent registration', async (t) => {
  const organizer = newWallet();
  const game = await setup(t, organizer.address);
  const host = game.client(organizer);
  const guest = game.client(newWallet());
  await host.login();
  await guest.login();
  await host.request('/session/challenge', { body: { wallet: '0'.repeat(44) }, expected: 400 });
  const contest = await host.request('', { body: { ...defaults, id: randomUUID(), maxPlayers: 1, durationMinutes: 1 }, expected: 201 });
  const path = `/${contest.id}`;
  const race = await Promise.all([host, guest].map(async (client) => {
    const response = await client.request(path + '/join', { body: {}, expected: [200, 409] });
    return { client, registered: response.registered };
  }));
  const winners = race.filter((result) => result.registered);
  assert.equal(winners.length, 1);
  const player = winners[0].client;
  const { attempt } = await player.request(path + '/attempts', { body: { attemptsUsed: 0 } });
  assert.equal(attempt.deadline, contest.endsAt);
  game.advance(60000);
  await player.request(`${path}/attempts/${attempt.id}/flip`, { body: { index: 0, version: 0 }, expected: 409 });
  assert.equal((await player.request(path)).attempt.status, 'expired');
  assert.deepEqual((await host.request(path + '/finalize', { body: {} })).standings, []);
});

test('each tie-break picks the best attempt per wallet and orders equal scores deterministically', async (t) => {
  const organizer = newWallet();
  const other = newWallet();
  const game = await setup(t, organizer.address);
  const host = game.client(organizer);
  const guest = game.client(other);
  await host.login();
  await guest.login();

  for (const tieBreak of ['fastest', 'fewest-moves']) {
    const contest = await host.request('', { body: { ...defaults, id: randomUUID(), maxAttempts: 2, tieBreak }, expected: 201 });
    const path = `/${contest.id}`;
    await host.request(path + '/join', { body: {} });
    await guest.request(path + '/join', { body: {} });
    const insert = game.db.prepare(`
      INSERT INTO tournament_attempts
        (id, tournament_id, wallet, number, started_at, deadline, state, moves, finished_at, score)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    // Seed equal scores and a lower second attempt to isolate ranking from gameplay.
    insert.run(randomUUID(), contest.id, organizer.address, 1, game.now, contest.endsAt, '{}', 10, game.now + 5000, 1000);
    insert.run(randomUUID(), contest.id, organizer.address, 2, game.now, contest.endsAt, '{}', 9, game.now + 5000, 950);
    insert.run(randomUUID(), contest.id, other.address, 1, game.now, contest.endsAt, '{}', 9, game.now + 10000, 1000);
    const standings = (await game.client().request(path)).standings;
    const expectedWinner = tieBreak === 'fastest' ? organizer.address : other.address;
    assert.equal(standings.length, 2);
    assert.equal(standings[0].wallet, expectedWinner);
    assert.ok(standings.every((row) => row.score === 1000));
  }
});
