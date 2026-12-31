export const DIFFICULTIES = {
  easy: { cardPairs: 6, timeLimit: 120 },
  medium: { cardPairs: 8, timeLimit: 180 },
  hard: { cardPairs: 12, timeLimit: 240 },
};

export function memoryScore(difficulty, elapsedSeconds, moves) {
  const { cardPairs, timeLimit } = DIFFICULTIES[difficulty];
  const timeBonus = Math.max(0, timeLimit - elapsedSeconds) * 10;
  const moveBonus = Math.max(0, cardPairs * 3 - moves) * 50;
  return cardPairs * 100 + timeBonus + moveBonus;
}
