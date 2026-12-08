import { describe, it, expect } from "vitest";
import {
  computeSeasonAccounting,
  FINE_KEYS,
  FINE_LABELS,
  INDIVIDUAL_COUPON_COST_PER_ROUND,
  PAYOUT_MIN_CORRECT,
  type AccountingRoundInput,
  type Fines,
  type SeasonAccountingInput,
} from "./season-accounting";

const NO_FINES: Fines = { lpl: 0, roundFedt: 0, totalFedt: 0, placement: 0 };

const ZACK = { userId: "u-zack", name: "Zack" };
const ANNA = { userId: "u-anna", name: "Anna" };
const ASE = { userId: "u-ase", name: "Åse" };

function round(
  overrides: Partial<AccountingRoundInput> & { roundNumber: number },
): AccountingRoundInput {
  return {
    roundId: `r${overrides.roundNumber}`,
    hasPredictions: false,
    jointCoupon: null,
    individuals: [],
    ...overrides,
  };
}

function input(overrides: Partial<SeasonAccountingInput> = {}): SeasonAccountingInput {
  return {
    rounds: [],
    fines: NO_FINES,
    participants: [ZACK, ANNA, ASE],
    ...overrides,
  };
}

describe("constants", () => {
  it("individual coupon cost is a flat 6 kr per round", () => {
    expect(INDIVIDUAL_COUPON_COST_PER_ROUND).toBe(6);
  });

  it("payout threshold is 10 correct", () => {
    expect(PAYOUT_MIN_CORRECT).toBe(10);
  });
});

describe("computeSeasonAccounting — mixed season", () => {
  // Round 1: joint coupon (120 rows, 11 correct, payout 245.50), Anna 10 correct payout 30,
  //          Zack 9 correct no payout, with predictions.
  // Round 2: no joint coupon, Zack 9 correct payout 0, with predictions.
  // Round 3: no predictions, no coupons at all.
  // Rounds are passed out of order to check ascending processing.
  const result = computeSeasonAccounting(
    input({
      rounds: [
        round({ roundNumber: 3, roundId: "r3" }),
        round({
          roundNumber: 1,
          roundId: "r1",
          hasPredictions: true,
          jointCoupon: { rows: 120, bestCorrect: 11, payout: 245.5 },
          individuals: [
            { userId: ZACK.userId, name: ZACK.name, correct: 9, payout: null },
            { userId: ANNA.userId, name: ANNA.name, correct: 10, payout: 30 },
          ],
        }),
        round({
          roundNumber: 2,
          roundId: "r2",
          hasPredictions: true,
          jointCoupon: null,
          individuals: [
            { userId: ZACK.userId, name: ZACK.name, correct: 9, payout: 0 },
          ],
        }),
      ],
      fines: { lpl: 20, roundFedt: 0, totalFedt: 10, placement: 0 },
    }),
  );

  it("income lines: joint payout first, then individual payout, in round order", () => {
    expect(result.incomeLines).toHaveLength(2);
    expect(result.incomeLines[0]).toMatchObject({
      kind: "jointPayout",
      amount: 245.5,
      roundId: "r1",
      roundNumber: 1,
    });
    expect(result.incomeLines[0].userId).toBeUndefined();
    expect(result.incomeLines[1]).toMatchObject({
      kind: "individualPayout",
      amount: 30,
      roundId: "r1",
      roundNumber: 1,
      userId: ANNA.userId,
    });
  });

  it("income lines carry Danish labels mentioning the round", () => {
    expect(result.incomeLines[0].label).toContain("1");
    expect(result.incomeLines[1].label).toContain("1");
    expect(result.incomeLines[1].label).toContain(ANNA.name);
  });

  it("expense lines: system cost, individual costs per round, then fines in FINE_KEYS order", () => {
    const kinds = result.expenseLines.map((l) => l.kind);
    expect(kinds).toEqual([
      "systemCost",
      "individualCost",
      "individualCost",
      "fine",
      "fine",
      "fine",
      "fine",
    ]);

    expect(result.expenseLines[0]).toMatchObject({
      kind: "systemCost",
      amount: 120,
      roundId: "r1",
      roundNumber: 1,
    });
    expect(result.expenseLines[1]).toMatchObject({
      kind: "individualCost",
      amount: 6,
      roundId: "r1",
      roundNumber: 1,
    });
    expect(result.expenseLines[2]).toMatchObject({
      kind: "individualCost",
      amount: 6,
      roundId: "r2",
      roundNumber: 2,
    });
  });

  it("fine lines are emitted in FINE_KEYS order with amounts and labels", () => {
    const fineLines = result.expenseLines.filter((l) => l.kind === "fine");
    expect(fineLines.map((l) => l.fineKey)).toEqual([...FINE_KEYS]);
    expect(fineLines.map((l) => l.amount)).toEqual([20, 0, 10, 0]);
    for (const line of fineLines) {
      expect(line.label).toBe(FINE_LABELS[line.fineKey!]);
    }
  });

  it("totals and net are computed from the lines", () => {
    // income: 245.50 + 30 = 275.50
    // expenses: 120 + 6 + 6 + (20 + 0 + 10 + 0) = 162
    expect(result.totalIncome).toBe(275.5);
    expect(result.totalExpenses).toBe(162);
    expect(result.net).toBe(113.5);
  });

  it("perPerson is net divided by participant count, rounded to 2 decimals", () => {
    // 113.50 / 3 = 37.8333...
    expect(result.perPerson).toBe(37.83);
  });

  it("participants are returned sorted by name with Danish collation (Åse after Zack)", () => {
    expect(result.participants.map((p) => p.name)).toEqual(["Anna", "Zack", "Åse"]);
  });

  it("eligible coupons: joint with 11 correct, Anna with 10 correct; Zack with 9 and no payout excluded", () => {
    expect(result.eligible).toHaveLength(2);
    expect(result.eligible[0]).toMatchObject({
      kind: "joint",
      roundId: "r1",
      roundNumber: 1,
      correct: 11,
      payout: 245.5,
    });
    expect(result.eligible[1]).toMatchObject({
      kind: "individual",
      roundId: "r1",
      roundNumber: 1,
      userId: ANNA.userId,
      name: ANNA.name,
      correct: 10,
      payout: 30,
    });
  });

  it("echoes the fines input", () => {
    expect(result.fines).toEqual({ lpl: 20, roundFedt: 0, totalFedt: 10, placement: 0 });
  });
});

describe("computeSeasonAccounting — costs", () => {
  it("round without a joint coupon produces no systemCost line", () => {
    const result = computeSeasonAccounting(
      input({
        rounds: [round({ roundNumber: 1, hasPredictions: true, jointCoupon: null })],
      }),
    );
    expect(result.expenseLines.some((l) => l.kind === "systemCost")).toBe(false);
  });

  it("systemCost amount equals the joint coupon row count", () => {
    const result = computeSeasonAccounting(
      input({
        rounds: [
          round({
            roundNumber: 1,
            hasPredictions: false,
            jointCoupon: { rows: 37, bestCorrect: null, payout: null },
          }),
        ],
      }),
    );
    const sys = result.expenseLines.filter((l) => l.kind === "systemCost");
    expect(sys).toHaveLength(1);
    expect(sys[0].amount).toBe(37);
  });

  it("individual cost is a flat 6 kr per round with predictions, not per member", () => {
    const result = computeSeasonAccounting(
      input({
        rounds: [
          round({
            roundNumber: 1,
            hasPredictions: true,
            individuals: [
              { userId: ZACK.userId, name: ZACK.name, correct: 3, payout: null },
              { userId: ANNA.userId, name: ANNA.name, correct: 4, payout: null },
              { userId: ASE.userId, name: ASE.name, correct: 5, payout: null },
            ],
          }),
        ],
      }),
    );
    const indiv = result.expenseLines.filter((l) => l.kind === "individualCost");
    expect(indiv).toHaveLength(1);
    expect(indiv[0].amount).toBe(6);
    expect(result.totalExpenses).toBe(6);
  });

  it("round without predictions produces no individualCost line", () => {
    const result = computeSeasonAccounting(
      input({
        rounds: [
          round({
            roundNumber: 1,
            hasPredictions: false,
            individuals: [{ userId: ZACK.userId, name: ZACK.name, correct: 12, payout: 50 }],
          }),
        ],
      }),
    );
    expect(result.expenseLines.some((l) => l.kind === "individualCost")).toBe(false);
    expect(result.incomeLines).toHaveLength(1);
  });

  it("individual cost is charged once per round with predictions across multiple rounds", () => {
    const result = computeSeasonAccounting(
      input({
        rounds: [
          round({ roundNumber: 1, hasPredictions: true }),
          round({ roundNumber: 2, hasPredictions: true }),
          round({ roundNumber: 3, hasPredictions: false }),
        ],
      }),
    );
    const indiv = result.expenseLines.filter((l) => l.kind === "individualCost");
    expect(indiv.map((l) => l.roundNumber)).toEqual([1, 2]);
    expect(result.totalExpenses).toBe(12);
  });
});

describe("computeSeasonAccounting — fines", () => {
  it("four fine lines are always present, in FINE_KEYS order, even when zero", () => {
    const result = computeSeasonAccounting(input());
    expect(result.expenseLines).toHaveLength(4);
    expect(result.expenseLines.map((l) => l.kind)).toEqual(["fine", "fine", "fine", "fine"]);
    expect(result.expenseLines.map((l) => l.fineKey)).toEqual([...FINE_KEYS]);
    expect(result.expenseLines.map((l) => l.amount)).toEqual([0, 0, 0, 0]);
  });

  it("fines are included in totalExpenses", () => {
    const result = computeSeasonAccounting(
      input({ fines: { lpl: 50, roundFedt: 25, totalFedt: 0, placement: 10 } }),
    );
    expect(result.totalExpenses).toBe(85);
    const fineSum = result.expenseLines
      .filter((l) => l.kind === "fine")
      .reduce((s, l) => s + l.amount, 0);
    expect(fineSum).toBe(85);
  });

  it("fines reduce net", () => {
    const result = computeSeasonAccounting(
      input({ fines: { lpl: 50, roundFedt: 25, totalFedt: 0, placement: 10 } }),
    );
    expect(result.net).toBe(-85);
  });
});

describe("computeSeasonAccounting — empty and edge inputs", () => {
  it("no rounds and zero fines: zero totals, net 0, four zero fine lines", () => {
    const result = computeSeasonAccounting(input());
    expect(result.incomeLines).toEqual([]);
    expect(result.totalIncome).toBe(0);
    expect(result.totalExpenses).toBe(0);
    expect(result.net).toBe(0);
    expect(result.perPerson).toBe(0);
    expect(result.eligible).toEqual([]);
  });

  it("zero participants: perPerson is null and nothing throws", () => {
    const run = () =>
      computeSeasonAccounting(
        input({
          participants: [],
          rounds: [
            round({
              roundNumber: 1,
              hasPredictions: true,
              individuals: [{ userId: ZACK.userId, name: ZACK.name, correct: 12, payout: 100 }],
            }),
          ],
        }),
      );
    expect(run).not.toThrow();
    const result = run();
    expect(result.perPerson).toBeNull();
    expect(result.participants).toEqual([]);
    expect(result.net).toBe(94);
  });

  it("participants with zero rounds still yield perPerson 0 when net is 0", () => {
    const result = computeSeasonAccounting(input());
    expect(result.perPerson).toBe(0);
  });
});

describe("computeSeasonAccounting — perPerson sign and rounding", () => {
  it("positive net: each person receives money (100 / 3 → 33.33)", () => {
    const result = computeSeasonAccounting(
      input({
        rounds: [
          round({
            roundNumber: 1,
            hasPredictions: false,
            individuals: [{ userId: ZACK.userId, name: ZACK.name, correct: 12, payout: 100 }],
          }),
        ],
      }),
    );
    expect(result.net).toBe(100);
    expect(result.perPerson).toBe(33.33);
  });

  it("negative net: each person pays (-100 / 3 → -33.33)", () => {
    const result = computeSeasonAccounting(
      input({ fines: { lpl: 100, roundFedt: 0, totalFedt: 0, placement: 0 } }),
    );
    expect(result.net).toBe(-100);
    expect(result.perPerson).toBe(-33.33);
  });

  it("rounds half-cent-ish quotients to 2 decimals (200 / 3 → 66.67)", () => {
    const result = computeSeasonAccounting(
      input({
        rounds: [
          round({
            roundNumber: 1,
            hasPredictions: false,
            individuals: [{ userId: ZACK.userId, name: ZACK.name, correct: 10, payout: 200 }],
          }),
        ],
      }),
    );
    expect(result.perPerson).toBe(66.67);
  });

  it("perPerson is divided by participant count, not by rounds or coupons", () => {
    const result = computeSeasonAccounting(
      input({
        participants: [ZACK, ANNA],
        rounds: [
          round({
            roundNumber: 1,
            hasPredictions: false,
            individuals: [{ userId: ZACK.userId, name: ZACK.name, correct: 10, payout: 80 }],
          }),
        ],
      }),
    );
    expect(result.perPerson).toBe(40);
  });
});

describe("computeSeasonAccounting — money precision", () => {
  it("0.1 + 0.2 style payouts sum exactly (no float drift)", () => {
    const result = computeSeasonAccounting(
      input({
        rounds: [
          round({
            roundNumber: 1,
            hasPredictions: false,
            individuals: [
              { userId: ZACK.userId, name: ZACK.name, correct: 10, payout: 0.1 },
              { userId: ANNA.userId, name: ANNA.name, correct: 10, payout: 0.2 },
            ],
          }),
        ],
      }),
    );
    expect(result.totalIncome).toBe(0.3);
    expect(result.net).toBe(0.3);
    expect(result.incomeLines.map((l) => l.amount)).toEqual([0.1, 0.2]);
  });

  it("many decimal payouts sum to an exact 2-decimal total", () => {
    const payouts = Array.from({ length: 10 }, () => 0.1);
    const result = computeSeasonAccounting(
      input({
        rounds: [
          round({
            roundNumber: 1,
            hasPredictions: false,
            individuals: payouts.map((payout, i) => ({
              userId: `u${i}`,
              name: `Spiller ${i}`,
              correct: 10,
              payout,
            })),
          }),
        ],
      }),
    );
    expect(result.totalIncome).toBe(1);
  });

  it("decimal fines sum exactly into totalExpenses", () => {
    const result = computeSeasonAccounting(
      input({ fines: { lpl: 0.1, roundFedt: 0.2, totalFedt: 0, placement: 0 } }),
    );
    expect(result.totalExpenses).toBe(0.3);
    expect(result.net).toBe(-0.3);
  });

  it("joint payout with cents plus individual payout adds exactly", () => {
    const result = computeSeasonAccounting(
      input({
        rounds: [
          round({
            roundNumber: 1,
            hasPredictions: false,
            jointCoupon: { rows: 0, bestCorrect: 11, payout: 245.5 },
            individuals: [{ userId: ANNA.userId, name: ANNA.name, correct: 10, payout: 0.07 }],
          }),
        ],
      }),
    );
    expect(result.totalIncome).toBe(245.57);
  });
});

describe("computeSeasonAccounting — eligible coupons", () => {
  it("includes joint coupon with bestCorrect >= 10 and excludes bestCorrect 9 without payout", () => {
    const withTen = computeSeasonAccounting(
      input({
        rounds: [
          round({
            roundNumber: 1,
            jointCoupon: { rows: 10, bestCorrect: 10, payout: null },
          }),
        ],
      }),
    );
    expect(withTen.eligible.map((e) => e.kind)).toEqual(["joint"]);

    const withNine = computeSeasonAccounting(
      input({
        rounds: [
          round({
            roundNumber: 1,
            jointCoupon: { rows: 10, bestCorrect: 9, payout: null },
          }),
        ],
      }),
    );
    expect(withNine.eligible).toEqual([]);
  });

  it("includes a joint coupon with bestCorrect < 10 when payout > 0", () => {
    const result = computeSeasonAccounting(
      input({
        rounds: [
          round({
            roundNumber: 1,
            jointCoupon: { rows: 10, bestCorrect: 9, payout: 50 },
          }),
        ],
      }),
    );
    expect(result.eligible).toHaveLength(1);
    expect(result.eligible[0]).toMatchObject({ kind: "joint", correct: 9, payout: 50 });
  });

  it("individual with correct >= 10 is eligible; correct 9 without payout is not", () => {
    const result = computeSeasonAccounting(
      input({
        rounds: [
          round({
            roundNumber: 1,
            individuals: [
              { userId: ZACK.userId, name: ZACK.name, correct: 9, payout: null },
              { userId: ANNA.userId, name: ANNA.name, correct: 10, payout: null },
            ],
          }),
        ],
      }),
    );
    expect(result.eligible).toHaveLength(1);
    expect(result.eligible[0]).toMatchObject({ kind: "individual", userId: ANNA.userId, correct: 10 });
  });

  it("individual with correct < 10 but payout > 0 is eligible", () => {
    const result = computeSeasonAccounting(
      input({
        rounds: [
          round({
            roundNumber: 1,
            individuals: [{ userId: ZACK.userId, name: ZACK.name, correct: 9, payout: 30 }],
          }),
        ],
      }),
    );
    expect(result.eligible).toHaveLength(1);
    expect(result.eligible[0]).toMatchObject({ kind: "individual", userId: ZACK.userId, payout: 30 });
  });

  it("ordering: by round, joint first, then individuals by name", () => {
    const result = computeSeasonAccounting(
      input({
        rounds: [
          round({
            roundNumber: 2,
            roundId: "r2",
            individuals: [{ userId: ANNA.userId, name: ANNA.name, correct: 12, payout: null }],
          }),
          round({
            roundNumber: 1,
            roundId: "r1",
            jointCoupon: { rows: 5, bestCorrect: 10, payout: null },
            // deliberately passed Zack before Anna
            individuals: [
              { userId: ZACK.userId, name: ZACK.name, correct: 11, payout: null },
              { userId: ANNA.userId, name: ANNA.name, correct: 10, payout: null },
            ],
          }),
        ],
      }),
    );
    expect(
      result.eligible.map((e) => [e.roundNumber, e.kind, e.name ?? null]),
    ).toEqual([
      [1, "joint", null],
      [1, "individual", ANNA.name],
      [1, "individual", ZACK.name],
      [2, "individual", ANNA.name],
    ]);
  });
});

describe("computeSeasonAccounting — participants", () => {
  it("sorts participants by name using Danish locale collation (Åse after Zack)", () => {
    const result = computeSeasonAccounting(
      input({ participants: [ZACK, ASE, ANNA] }),
    );
    expect(result.participants.map((p) => p.name)).toEqual(["Anna", "Zack", "Åse"]);
  });

  it("preserves userId and name on each participant", () => {
    const result = computeSeasonAccounting(input({ participants: [ASE, ANNA] }));
    expect(result.participants).toEqual([ANNA, ASE]);
  });
});

describe("computeSeasonAccounting — round processing order", () => {
  it("processes rounds in ascending roundNumber regardless of input order", () => {
    const result = computeSeasonAccounting(
      input({
        rounds: [
          round({
            roundNumber: 5,
            roundId: "r5",
            individuals: [{ userId: ZACK.userId, name: ZACK.name, correct: 10, payout: 5 }],
          }),
          round({
            roundNumber: 2,
            roundId: "r2",
            individuals: [{ userId: ZACK.userId, name: ZACK.name, correct: 10, payout: 2 }],
          }),
        ],
      }),
    );
    expect(result.incomeLines.map((l) => l.roundNumber)).toEqual([2, 5]);
    expect(result.eligible.map((e) => e.roundNumber)).toEqual([2, 5]);
  });
});
