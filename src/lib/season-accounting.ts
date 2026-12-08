/**
 * Pure season accounting: turns per-round coupon facts into income and
 * expense lines, totals, the per-person settlement and the list of coupons
 * that qualify for a payout. No Prisma imports; see season-accounting-data.ts
 * for loading the input from the database.
 *
 * Money is summed in integer øre internally to avoid float drift.
 */

export const INDIVIDUAL_COUPON_COST_PER_ROUND = 6; // kr, flat per round (not per member)
export const PAYOUT_MIN_CORRECT = 10;

export type FineKey = "lpl" | "roundFedt" | "totalFedt" | "placement";
export type Fines = Record<FineKey, number>;
export const FINE_KEYS: FineKey[] = ["lpl", "roundFedt", "totalFedt", "placement"];
export const FINE_LABELS: Record<FineKey, string> = {
  lpl: "LPL-bøde",
  roundFedt: "Fedt pr. runde",
  totalFedt: "Samlet fedt",
  placement: "Placeringsbøde",
};

export interface AccountingParticipant {
  userId: string;
  name: string;
}

export interface AccountingRoundInput {
  roundId: string;
  roundNumber: number;
  hasPredictions: boolean; // round counts for the 6 kr individual cost
  /** Only set for group coupons with status final or submitted. */
  jointCoupon: { rows: number; bestCorrect: number | null; payout: number | null } | null;
  individuals: { userId: string; name: string; correct: number | null; payout: number | null }[];
}

export interface SeasonAccountingInput {
  rounds: AccountingRoundInput[];
  fines: Fines;
  participants: AccountingParticipant[];
}

export type AccountingLineKind =
  | "jointPayout"
  | "individualPayout"
  | "systemCost"
  | "individualCost"
  | "fine";

export interface AccountingLine {
  kind: AccountingLineKind;
  label: string; // Danish, e.g. "Runde 3 – Fælleskupon"
  amount: number; // always positive kr, 2 decimals
  roundId?: string;
  roundNumber?: number;
  userId?: string;
  fineKey?: FineKey;
}

export interface EligibleCoupon {
  kind: "joint" | "individual";
  roundId: string;
  roundNumber: number;
  userId?: string;
  name?: string; // individual only
  correct: number | null;
  payout: number | null;
}

export interface SeasonAccounting {
  incomeLines: AccountingLine[];
  expenseLines: AccountingLine[];
  totalIncome: number;
  totalExpenses: number;
  net: number; // totalIncome - totalExpenses
  participants: AccountingParticipant[]; // sorted by name (localeCompare "da")
  perPerson: number | null; // round2(net / participants.length); null when 0 participants
  eligible: EligibleCoupon[];
  fines: Fines;
}

const toOre = (kr: number): number => Math.round(kr * 100);
const fromOre = (ore: number): number => (ore === 0 ? 0 : ore / 100);

const byNameDa = (a: { name: string }, b: { name: string }): number =>
  a.name.localeCompare(b.name, "da");

function isEligible(correct: number | null, payoutOre: number): boolean {
  return (correct !== null && correct >= PAYOUT_MIN_CORRECT) || payoutOre > 0;
}

export function computeSeasonAccounting(input: SeasonAccountingInput): SeasonAccounting {
  const rounds = [...input.rounds].sort((a, b) => a.roundNumber - b.roundNumber);

  const incomeLines: AccountingLine[] = [];
  const expenseLines: AccountingLine[] = [];
  const eligible: EligibleCoupon[] = [];

  for (const round of rounds) {
    const { roundId, roundNumber } = round;
    const joint = round.jointCoupon;

    if (joint) {
      const jointPayoutOre = joint.payout === null ? 0 : toOre(joint.payout);
      if (jointPayoutOre > 0) {
        incomeLines.push({
          kind: "jointPayout",
          label: `Runde ${roundNumber} – Fælleskupon`,
          amount: fromOre(jointPayoutOre),
          roundId,
          roundNumber,
        });
      }
      if (isEligible(joint.bestCorrect, jointPayoutOre)) {
        eligible.push({
          kind: "joint",
          roundId,
          roundNumber,
          correct: joint.bestCorrect,
          payout: joint.payout,
        });
      }
    }

    for (const ind of round.individuals) {
      const payoutOre = ind.payout === null ? 0 : toOre(ind.payout);
      if (payoutOre > 0) {
        incomeLines.push({
          kind: "individualPayout",
          label: `Runde ${roundNumber} – ${ind.name}`,
          amount: fromOre(payoutOre),
          roundId,
          roundNumber,
          userId: ind.userId,
        });
      }
    }

    // Eligible individuals are listed by name, after the joint coupon.
    for (const ind of [...round.individuals].sort(byNameDa)) {
      if (isEligible(ind.correct, ind.payout === null ? 0 : toOre(ind.payout))) {
        eligible.push({
          kind: "individual",
          roundId,
          roundNumber,
          userId: ind.userId,
          name: ind.name,
          correct: ind.correct,
          payout: ind.payout,
        });
      }
    }

    if (joint) {
      expenseLines.push({
        kind: "systemCost",
        label: `Runde ${roundNumber} – System (${joint.rows} rækker)`,
        amount: fromOre(toOre(joint.rows)),
        roundId,
        roundNumber,
      });
    }
    if (round.hasPredictions) {
      expenseLines.push({
        kind: "individualCost",
        label: `Runde ${roundNumber} – Enkeltkuponer`,
        amount: fromOre(toOre(INDIVIDUAL_COUPON_COST_PER_ROUND)),
        roundId,
        roundNumber,
      });
    }
  }

  for (const key of FINE_KEYS) {
    expenseLines.push({
      kind: "fine",
      label: FINE_LABELS[key],
      amount: fromOre(toOre(input.fines[key])),
      fineKey: key,
    });
  }

  const incomeOre = incomeLines.reduce((sum, l) => sum + toOre(l.amount), 0);
  const expenseOre = expenseLines.reduce((sum, l) => sum + toOre(l.amount), 0);
  const netOre = incomeOre - expenseOre;

  const participants = [...input.participants].sort(byNameDa);
  const perPerson =
    participants.length === 0
      ? null
      : fromOre(Math.round(netOre / participants.length));

  return {
    incomeLines,
    expenseLines,
    totalIncome: fromOre(incomeOre),
    totalExpenses: fromOre(expenseOre),
    net: fromOre(netOre),
    participants,
    perPerson,
    eligible,
    fines: { ...input.fines },
  };
}
