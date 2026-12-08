import { prisma } from "./prisma";
import { settleFromPrisma } from "./group-coupon-settlement-data";
import { getSystem } from "./coupon-systems";
import { computeRoundScores, type RoundScoreUser } from "./round-scores";
import {
  computeSeasonAccounting,
  type AccountingRoundInput,
  type SeasonAccounting,
  type SeasonAccountingInput,
} from "./season-accounting";

export interface SeasonAccountingResponse {
  season: { id: string; name: string };
  accounting: SeasonAccounting;
}

/**
 * Load a season's coupon facts from the database and compute its accounting.
 * Returns null when the season does not exist.
 */
export async function loadSeasonAccounting(
  seasonId: string
): Promise<SeasonAccountingResponse | null> {
  const season = await prisma.season.findUnique({
    where: { id: seasonId },
    include: {
      rounds: {
        orderBy: { roundNumber: "asc" },
        include: {
          matches: {
            orderBy: { matchNumber: "asc" },
            include: {
              predictions: {
                include: { user: { select: { id: true, displayName: true } } },
              },
            },
          },
          groupCoupon: {
            include: { matches: { include: { match: true } } },
          },
          couponPayouts: {
            include: { user: { select: { id: true, displayName: true } } },
          },
        },
      },
    },
  });

  if (!season) return null;

  const participantsById = new Map<string, { userId: string; name: string }>();
  const rounds: AccountingRoundInput[] = season.rounds.map((round) => {
    const matches = round.matches;
    const users = new Map<string, RoundScoreUser>();
    for (const match of matches) {
      for (const p of match.predictions) {
        users.set(p.user.id, { id: p.user.id, displayName: p.user.displayName });
        participantsById.set(p.user.id, { userId: p.user.id, name: p.user.displayName });
      }
    }

    const hasPredictions = users.size > 0;
    const roundHasResults = matches.length > 0 && matches.every((m) => m.result !== null);

    const coupon = round.groupCoupon;
    let jointCoupon: AccountingRoundInput["jointCoupon"] = null;
    if (coupon && (coupon.status === "final" || coupon.submittedAt !== null)) {
      const settlement = settleFromPrisma(coupon, round.status);
      jointCoupon = {
        rows: getSystem(coupon.systemCode)?.rows ?? 0,
        bestCorrect: settlement.status === "settled" ? settlement.bestRow.correct : null,
        payout: coupon.payout === null ? null : Number(coupon.payout),
      };
    }

    const scores = computeRoundScores(
      matches.map((m) => ({
        result: m.result,
        oddsHome: m.oddsHome,
        oddsDraw: m.oddsDraw,
        oddsAway: m.oddsAway,
        fedtHome: m.fedtHome,
        fedtDraw: m.fedtDraw,
        fedtAway: m.fedtAway,
        predictions: m.predictions.map((p) => ({ userId: p.userId, pick: p.pick })),
      })),
      [...users.values()]
    );
    const correctByUser = new Map(
      scores.map((s) => [s.user.id, roundHasResults ? s.points : null])
    );

    const payoutByUser = new Map(
      round.couponPayouts.map((p) => [p.userId, Number(p.amount)])
    );
    const payoutNameByUser = new Map(
      round.couponPayouts.map((p) => [p.userId, p.user.displayName])
    );

    // Include payout holders even without predictions so their payout is not dropped.
    const individualIds = new Set([...users.keys(), ...payoutByUser.keys()]);
    const individuals = [...individualIds].map((userId) => {
      const name = users.get(userId)?.displayName ?? payoutNameByUser.get(userId) ?? "";
      return {
        userId,
        name,
        correct: correctByUser.get(userId) ?? null,
        payout: payoutByUser.get(userId) ?? null,
      };
    });

    return {
      roundId: round.id,
      roundNumber: round.roundNumber,
      hasPredictions,
      jointCoupon,
      individuals,
    };
  });

  const input: SeasonAccountingInput = {
    rounds,
    fines: {
      lpl: Number(season.fineLpl),
      roundFedt: Number(season.fineRoundFedt),
      totalFedt: Number(season.fineTotalFedt),
      placement: Number(season.finePlacement),
    },
    participants: [...participantsById.values()],
  };

  return {
    season: { id: season.id, name: season.name },
    accounting: computeSeasonAccounting(input),
  };
}
