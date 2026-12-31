import { v4 as uuidv4 } from 'uuid';

export interface LeaderboardEntry {
  id: string;
  playerWallet: string;
  score: number;
  difficulty: string;
  moves: number;
  time: number;
  date: Date;
  tournamentId?: string;
}

export class LeaderboardManager {
  private static readonly LEADERBOARD_STORAGE_KEY = 'solana_memory_game_leaderboard';

  /**
   * Add a score to the leaderboard
   */
  static addScore(
    playerWallet: string,
    score: number,
    difficulty: string,
    moves: number,
    time: number
  ): LeaderboardEntry {
    try {
      const normalizedScore = Number.isFinite(score) ? Math.max(0, Math.round(score)) : 0;
      const normalizedMoves = Number.isFinite(moves) ? Math.max(0, Math.round(moves)) : 0;
      const normalizedTime = Number.isFinite(time) ? Math.max(0, Math.round(time)) : 0;

      // Create entry
      const entry: LeaderboardEntry = {
        id: uuidv4(),
        playerWallet,
        score: normalizedScore,
        difficulty,
        moves: normalizedMoves,
        time: normalizedTime,
        date: new Date()
      };

      // Get existing leaderboard
      const leaderboard = this.getLeaderboard();
      
      // Add new entry
      leaderboard.push(entry);
      
      // Sort by score (descending)
      leaderboard.sort((a, b) => b.score - a.score);
      
      // Save updated leaderboard
      localStorage.setItem(this.LEADERBOARD_STORAGE_KEY, JSON.stringify(leaderboard));
      
      return entry;
    } catch (error) {
      console.error('Error adding score:', error);
      throw error;
    }
  }

  /**
   * Get the full leaderboard
   */
  static getLeaderboard(): LeaderboardEntry[] {
    try {
      const leaderboardData = localStorage.getItem(this.LEADERBOARD_STORAGE_KEY);
      if (!leaderboardData) {
        return [];
      }

      const parsed = JSON.parse(leaderboardData);
      if (!Array.isArray(parsed)) {
        return [];
      }

      return parsed.map((entry) => this.normalizeEntry(entry));
    } catch (error) {
      console.error('Error getting leaderboard:', error);
      return [];
    }
  }

  private static normalizeEntry(entry: any): LeaderboardEntry {
    const fallbackDate = entry?.date ? new Date(entry.date) : new Date();
    return {
      id: entry?.id ?? uuidv4(),
      playerWallet: entry?.playerWallet ?? 'Unknown Player',
      score: Number.isFinite(Number(entry?.score)) ? Number(entry.score) : 0,
      difficulty: entry?.difficulty ?? 'easy',
      moves: Number.isFinite(Number(entry?.moves)) ? Number(entry.moves) : 0,
      time: Number.isFinite(Number(entry?.time)) ? Number(entry.time) : 0,
      date: fallbackDate,
      tournamentId: entry?.tournamentId
    };
  }

  /**
   * Get leaderboard filtered by difficulty
   */
  static getLeaderboardByDifficulty(difficulty: string): LeaderboardEntry[] {
    try {
      const leaderboard = this.getLeaderboard();
      return leaderboard
        .filter(entry => entry.difficulty === difficulty && !entry.tournamentId)
        .sort((a, b) => b.score - a.score);
    } catch (error) {
      console.error('Error getting leaderboard by difficulty:', error);
      return [];
    }
  }

  /**
   * Get a player's best score
   */
  static getPlayerBestScore(playerWallet: string, difficulty: string): number {
    try {
      const leaderboard = this.getLeaderboard();
      const playerEntries = leaderboard.filter(
        entry => entry.playerWallet === playerWallet && 
                entry.difficulty === difficulty &&
                !entry.tournamentId // Exclude tournament scores
      );
      
      if (playerEntries.length === 0) {
        return 0;
      }
      
      // Return highest score
      return Math.max(...playerEntries.map(entry => entry.score));
    } catch (error) {
      console.error('Error getting player best score:', error);
      return 0;
    }
  }

  /**
   * Get a player's rank on the leaderboard
   */
  static getPlayerRank(playerWallet: string, difficulty: string): number {
    try {
      const leaderboard = this.getLeaderboardByDifficulty(difficulty);
      
      // Find the player's best entry
      const bestPlayerScore = this.getPlayerBestScore(playerWallet, difficulty);
      
      if (bestPlayerScore === 0) {
        return 0; // Player has no scores
      }
      
      // Find the rank (position + 1)
      const position = leaderboard.findIndex(
        entry => entry.playerWallet === playerWallet && entry.score === bestPlayerScore
      );
      
      return position !== -1 ? position + 1 : 0;
    } catch (error) {
      console.error('Error getting player rank:', error);
      return 0;
    }
  }
}
