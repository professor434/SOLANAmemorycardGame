export type Difficulty = 'easy' | 'medium' | 'hard';
export type TieBreak = 'fastest' | 'fewest-moves';

export interface Tournament {
  id: string;
  name: string;
  difficulty: Difficulty;
  startsAt: number;
  endsAt: number;
  maxPlayers: number;
  maxAttempts: number;
  tieBreak: TieBreak;
  playerCount: number;
  status: 'open' | 'closed' | 'finalized';
}

export interface Standing {
  rank: number;
  wallet: string;
  score: number;
  moves: number;
  elapsedMs: number;
}

export interface Attempt {
  id: string;
  version: number;
  status: 'active' | 'completed' | 'expired';
  deadline: number;
  moves: number;
  score: number | null;
  elapsedMs: number | null;
  hideAt: number | null;
  cards: { face: number | null; matched: boolean }[];
}

export interface TournamentDetail {
  tournament: Tournament;
  standings: Standing[];
  canFinalize: boolean;
  registered: boolean;
  attemptsUsed: number;
  attempt: Attempt | null;
  serverNow: number;
  receivedAt: number;
}

export interface Session {
  wallet: string;
  organizer: boolean;
}

export class TournamentApiError extends Error {
  constructor(message: string, public readonly status: number) {
    super(message);
  }
}

export async function tournamentApi<T>(path: string, options: { wallet?: string; body?: object; signal?: AbortSignal } = {}) {
  const { body, wallet, signal } = options;
  const headers = new Headers({ Accept: 'application/json' });
  if (wallet) headers.set('X-Tournament-Wallet', wallet);
  if (body) headers.set('Content-Type', 'application/json');
  const response = await fetch(`/api/tournaments${path}`, {
    headers, signal, credentials: 'same-origin',
    method: body ? 'POST' : 'GET', body: body ? JSON.stringify(body) : undefined,
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || (data === null && path !== '/session')) {
    throw new TournamentApiError(data?.error ?? 'Tournament service unavailable.', response.status);
  }
  return data as T;
}
