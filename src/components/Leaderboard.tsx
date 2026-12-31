import { useMemo } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { LeaderboardManager } from '@/lib/leaderboard';
import { formatTime, truncateWalletAddress } from '@/lib/utils';

export default function Leaderboard({ difficulty, refreshTrigger }: { difficulty: string; refreshTrigger: number }) {
  const scores = useMemo(() => LeaderboardManager.getLeaderboardByDifficulty(difficulty).slice(0, 10), [difficulty, refreshTrigger]);
  return (
    <Card>
      <CardHeader><CardTitle>Practice leaderboard</CardTitle></CardHeader>
      <CardContent>
        {scores.length === 0 ? <p className="text-sm text-muted-foreground">No practice scores on this browser yet.</p> : (
          <ol className="space-y-3">
            {scores.map((entry, index) => (
              <li key={entry.id} className="flex justify-between gap-3 text-sm">
                <span title={entry.playerWallet}>{index + 1}. {truncateWalletAddress(entry.playerWallet)}</span>
                <span>{entry.score} pts · {formatTime(entry.time)}</span>
              </li>
            ))}
          </ol>
        )}
      </CardContent>
    </Card>
  );
}
