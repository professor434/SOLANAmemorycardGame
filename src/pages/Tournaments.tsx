import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useWallet } from '@solana/wallet-adapter-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router-dom';
import bs58 from 'bs58';
import WalletButton from '@/components/WalletButton';
import { BACKGROUND_URL, MemoryCardTile, cardFaceUrl } from '@/components/MemoryCardTile';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { formatTime, truncateWalletAddress } from '@/lib/utils';
import {
  tournamentApi, TournamentApiError, type Attempt, type Session, type Standing,
  type TieBreak, type Tournament, type TournamentDetail,
} from '@/lib/tournaments';

const tieBreakLabel: Record<TieBreak, string> = {
  fastest: 'Fastest time, then fewest moves',
  'fewest-moves': 'Fewest moves, then fastest time',
};

const statusLabel = { open: 'Open', closed: 'Awaiting finalization', finalized: 'Finalized' };
const selectClass = 'h-10 w-full rounded-md border border-input bg-background px-3 text-sm';

function CreateTournament({ disabled, onCreate }: { disabled: boolean; onCreate: (body: object) => Promise<boolean> }) {
  const request = useRef<{ key: string; id: string }>();

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const element = event.currentTarget;
    const form = new FormData(element);
    const config = {
      name: String(form.get('name')).trim(), difficulty: form.get('difficulty'),
      durationMinutes: Number(form.get('durationMinutes')), maxPlayers: Number(form.get('maxPlayers')),
      maxAttempts: Number(form.get('maxAttempts')), tieBreak: form.get('tieBreak'),
    };
    const key = JSON.stringify(config);
    if (request.current?.key !== key) request.current = { key, id: crypto.randomUUID() };
    if (await onCreate({ id: request.current.id, ...config })) {
      request.current = undefined;
      element.reset();
    }
  }

  return (
    <Card>
      <CardHeader><CardTitle>Create tournament</CardTitle></CardHeader>
      <CardContent>
        <form onSubmit={submit}>
          <fieldset disabled={disabled} className="grid gap-3 text-sm sm:grid-cols-2">
            <label className="space-y-1 sm:col-span-2">Tournament name<Input name="name" required maxLength={100} /></label>
            <label className="space-y-1">Duration (minutes)
              <Input name="durationMinutes" type="number" min={1} max={43200} defaultValue={60} required />
            </label>
            <label className="space-y-1">Difficulty
              <select name="difficulty" className={selectClass} defaultValue="medium">
                <option value="easy">Easy · 6 pairs</option>
                <option value="medium">Medium · 8 pairs</option>
                <option value="hard">Hard · 12 pairs</option>
              </select>
            </label>
            <label className="space-y-1">Player limit
              <Input name="maxPlayers" type="number" min={1} max={1000} defaultValue={32} required />
            </label>
            <label className="space-y-1">Attempts per player
              <Input name="maxAttempts" type="number" min={1} max={20} defaultValue={3} required />
            </label>
            <label className="space-y-1 sm:col-span-2">Score tie-break
              <select name="tieBreak" className={selectClass}>
                {Object.entries(tieBreakLabel).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
              </select>
            </label>
            <Button className="sm:col-span-2" type="submit">Open registration and play</Button>
          </fieldset>
        </form>
      </CardContent>
    </Card>
  );
}

function TournamentBoard({ detail, blocked, onFlip }: {
  detail: TournamentDetail;
  blocked: boolean;
  onFlip: (index: number, attempt: Attempt) => void;
}) {
  const { attempt } = detail;
  const [now, setNow] = useState(performance.now());
  useEffect(() => {
    const interval = window.setInterval(() => setNow(performance.now()), 100);
    return () => window.clearInterval(interval);
  }, []);
  if (!attempt) return null;

  const serverTime = detail.serverNow + Math.max(0, now - detail.receivedAt);
  const remaining = Math.max(0, Math.ceil((attempt.deadline - serverTime) / 1000));
  const active = attempt.status === 'active' && remaining > 0;
  const mismatchClosed = attempt.hideAt !== null && serverTime >= attempt.hideAt;
  const playBlocked = blocked || !active || (attempt.hideAt !== null && !mismatchClosed);

  return (
    <section aria-label="Tournament board" className="space-y-4">
      <div className="flex flex-wrap gap-x-6 gap-y-2 text-sm">
        <span>Moves <strong>{attempt.moves}</strong></span>
        {active && <span>Time left <strong role="timer" className="tabular-nums">{formatTime(remaining)}</strong></span>}
        {attempt.status === 'completed' && <span role="status">Score recorded · <strong>{attempt.score} points</strong></span>}
        {!active && attempt.status !== 'completed' && <span role="status">Time expired</span>}
      </div>
      <div className="grid grid-cols-3 gap-2 sm:grid-cols-4 lg:grid-cols-6">
        {attempt.cards.map(({ face, matched }, index) => (
          <MemoryCardTile
            key={`${attempt.id}-${index}`} index={index} matched={matched} disabled={playBlocked}
            image={face !== null && (matched || (active && !mismatchClosed)) ? cardFaceUrl(face) : null}
            onFlip={() => onFlip(index, attempt)}
          />
        ))}
      </div>
    </section>
  );
}

function Standings({ rows, finalized }: { rows: Standing[]; finalized: boolean }) {
  return (
    <Card>
      <CardHeader><CardTitle>{finalized ? 'Final results' : 'Live standings'}</CardTitle></CardHeader>
      <CardContent>
        {rows.length === 0 ? <p className="text-sm text-muted-foreground">No completed attempts yet.</p> : (
          <table className="w-full text-left text-sm tabular-nums">
            <thead className="text-muted-foreground">
              <tr><th scope="col">Rank</th><th scope="col">Wallet</th><th scope="col">Score</th><th scope="col">Moves</th><th scope="col">Time</th></tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.wallet} className="border-t">
                  <td className="py-2">{row.rank}</td>
                  <td title={row.wallet}>{truncateWalletAddress(row.wallet)}</td>
                  <td>{row.score}</td><td>{row.moves}</td><td>{(row.elapsedMs / 1000).toFixed(3)}s</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </CardContent>
    </Card>
  );
}

export default function Tournaments() {
  const { publicKey, signMessage } = useWallet();
  const wallet = publicKey?.toBase58();
  const [params, setParams] = useSearchParams();
  const contestId = params.get('contest');
  const client = useQueryClient();
  const [pending, setPending] = useState(false);
  const busy = useRef(false);
  const [error, setError] = useState('');
  const sessionKey = ['tournament-session', wallet] as const;
  const session = useQuery({
    queryKey: sessionKey, enabled: Boolean(wallet), retry: false,
    queryFn: ({ signal }) => tournamentApi<Session | null>('/session', { wallet, signal }),
  });
  const identity = wallet && session.data?.wallet === wallet ? session.data : null;
  const list = useQuery({
    queryKey: ['tournament-list'], refetchInterval: 10000, retry: false,
    queryFn: ({ signal }) => tournamentApi<Tournament[]>('', { signal }),
  });
  const detailKey = ['tournament-detail', contestId, identity?.wallet] as const;
  const selected = useQuery({
    queryKey: detailKey, enabled: Boolean(contestId), retry: false, refetchInterval: pending ? false : 3000,
    queryFn: async ({ signal }) => ({
      ...await tournamentApi<TournamentDetail>(`/${contestId}`, { wallet: identity?.wallet, signal }),
      receivedAt: performance.now(),
    }),
  });
  const detail = selected.data;
  const tournament = detail?.tournament;

  useEffect(() => {
    if (selected.error instanceof TournamentApiError && selected.error.status === 401) {
      void client.invalidateQueries({ queryKey: ['tournament-session', wallet] });
    }
  }, [selected.error, client, wallet]);

  async function run(operation: () => Promise<void>) {
    if (busy.current) return false;
    busy.current = true;
    setPending(true);
    setError('');
    try {
      await operation();
      return true;
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Tournament request failed.');
      if (failure instanceof TournamentApiError && failure.status === 401) await session.refetch();
      if (contestId) await client.invalidateQueries({ queryKey: detailKey });
      return false;
    } finally {
      setPending(false);
      busy.current = false;
    }
  }

  function signIn() {
    if (!wallet || !signMessage) return;
    void run(async () => {
      const { message } = await tournamentApi<{ message: string }>('/session/challenge', { body: { wallet } });
      const signature = bs58.encode(await signMessage(new TextEncoder().encode(message)));
      const result = await tournamentApi<Session>('/session', { body: { wallet, signature } });
      client.setQueryData(sessionKey, result);
    });
  }

  function createTournament(body: object) {
    return run(async () => {
      const created = await tournamentApi<Tournament>('', { wallet, body });
      await client.invalidateQueries({ queryKey: ['tournament-list'] });
      setParams({ contest: created.id });
    });
  }

  function updateContest(action: 'join' | 'attempts' | 'finalize') {
    if (!detail) return;
    void run(async () => {
      await tournamentApi(`/${detail.tournament.id}/${action}`, {
        wallet, body: action === 'attempts' ? { attemptsUsed: detail.attemptsUsed } : {},
      });
      await Promise.all([
        client.invalidateQueries({ queryKey: detailKey }),
        client.invalidateQueries({ queryKey: ['tournament-list'] }),
      ]);
    });
  }

  function flip(index: number, attempt: Attempt) {
    void run(async () => {
      await client.cancelQueries({ queryKey: detailKey });
      const update = await tournamentApi<{ attempt: Attempt; serverNow: number }>(
        `/${contestId}/attempts/${attempt.id}/flip`, { wallet, body: { index, version: attempt.version } },
      );
      client.setQueryData<TournamentDetail>(detailKey, (previous) => previous && ({
        ...previous, ...update, receivedAt: performance.now(),
      }));
      if (update.attempt.status === 'completed') await client.invalidateQueries({ queryKey: detailKey });
    });
  }

  return (
    <main className="min-h-screen bg-cover bg-center bg-fixed" style={{ backgroundImage: `linear-gradient(#050819ed,#050819c9), url(${BACKGROUND_URL})` }}>
      <div className="mx-auto max-w-6xl px-4 py-8">
        <header className="mb-8 flex flex-wrap items-center justify-between gap-4 border-b border-amber-300/30 pb-5">
          <div>
            <Link to="/" className="text-sm font-semibold text-amber-300 hover:underline">Thronos Memory · Practice</Link>
            <h1 className="mt-1 text-3xl font-semibold text-slate-50">Tournaments</h1>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <WalletButton />
            {wallet && !identity && signMessage && <Button onClick={signIn} disabled={pending || session.isLoading}>Sign in to tournaments</Button>}
          </div>
        </header>
        {wallet && !identity && !signMessage && <p className="mb-4 text-sm text-amber-200">Choose a Solana wallet that supports message signing.</p>}
        {error && <p role="alert" className="mb-4 rounded border border-rose-400/40 bg-rose-950 p-3 text-rose-200">{error}</p>}
        {list.isError && <p role="alert" className="mb-4 text-amber-200">The tournament service is unavailable. <button className="underline" onClick={() => list.refetch()}>Retry</button></p>}

        <div className="grid gap-6 lg:grid-cols-[minmax(240px,1fr)_minmax(0,2fr)]">
          <aside className="space-y-5">
            <Card>
              <CardHeader><CardTitle>Tournament list</CardTitle></CardHeader>
              <CardContent className="space-y-2">
                {list.isLoading && <p role="status">Loading tournaments…</p>}
                {list.data?.length === 0 && <p className="text-sm text-muted-foreground">No tournaments yet.</p>}
                {list.data?.map((row) => (
                  <Link key={row.id} to={`?contest=${row.id}`} aria-current={contestId === row.id ? 'page' : undefined}
                    onClick={() => setError('')}
                    className="block rounded-md border px-3 py-2 hover:border-amber-300/60 aria-[current=page]:border-amber-300">
                    <span className="block font-medium">{row.name}</span>
                    <span className="text-sm capitalize text-muted-foreground">{row.difficulty} · {statusLabel[row.status]}</span>
                  </Link>
                ))}
              </CardContent>
            </Card>
            {identity?.organizer && <CreateTournament key={identity.wallet} disabled={pending} onCreate={createTournament} />}
          </aside>

          <div className="min-w-0 space-y-5">
            {!contestId && Boolean(list.data?.length) && <p className="rounded border bg-card p-5">Select a tournament to view its rules and standings.</p>}
            {contestId && selected.isLoading && <p role="status">Loading tournament…</p>}
            {selected.isError && <p role="alert">{selected.error.message}</p>}
            {detail && tournament && (
              <>
                <Card className="border-amber-300/30">
                  <CardHeader>
                    <CardTitle>{tournament.name}</CardTitle>
                    <p className="text-sm font-medium text-amber-200">{statusLabel[tournament.status]}</p>
                  </CardHeader>
                  <CardContent className="space-y-4">
                    <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-3">
                      <div><dt className="text-muted-foreground">Difficulty</dt><dd className="capitalize">{tournament.difficulty}</dd></div>
                      <div><dt className="text-muted-foreground">Players</dt><dd>{tournament.playerCount} / {tournament.maxPlayers}</dd></div>
                      <div><dt className="text-muted-foreground">Attempts per player</dt><dd>{tournament.maxAttempts}</dd></div>
                      <div><dt className="text-muted-foreground">Closes</dt><dd><time dateTime={new Date(tournament.endsAt).toISOString()}>{new Date(tournament.endsAt).toLocaleString()}</time></dd></div>
                      <div className="col-span-2"><dt className="text-muted-foreground">Score tie-break</dt><dd>{tieBreakLabel[tournament.tieBreak]}</dd></div>
                    </dl>
                    {tournament.status === 'open' && !identity && <p className="text-sm">Connect a Solana wallet and sign in to join.</p>}
                    {identity && !detail.registered && tournament.status === 'open' && (
                      <Button disabled={pending || tournament.playerCount >= tournament.maxPlayers} onClick={() => updateContest('join')}>Join tournament</Button>
                    )}
                    {detail.registered && (
                      <div className="flex flex-wrap items-center gap-3">
                        <p className="text-sm">Registered · {detail.attemptsUsed} / {tournament.maxAttempts} attempts used</p>
                        {tournament.status === 'open' && detail.attempt?.status !== 'active' && detail.attemptsUsed < tournament.maxAttempts && (
                          <Button disabled={pending} onClick={() => updateContest('attempts')}>Start attempt</Button>
                        )}
                      </div>
                    )}
                    {detail.canFinalize && tournament.status === 'closed' && (
                      <Button disabled={pending} onClick={() => updateContest('finalize')}>Finalize results</Button>
                    )}
                    {detail.attempt && <TournamentBoard detail={detail} blocked={pending || selected.isError} onFlip={flip} />}
                  </CardContent>
                </Card>
                <Standings rows={detail.standings} finalized={tournament.status === 'finalized'} />
              </>
            )}
          </div>
        </div>
      </div>
    </main>
  );
}
