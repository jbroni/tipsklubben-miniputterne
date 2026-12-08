import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAdmin } from "@/lib/auth";
import { loadSeasonAccounting } from "@/lib/season-accounting-data";
import { FINE_KEYS, type Fines } from "@/lib/season-accounting";

const MAX_AMOUNT = 1_000_000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const FINE_COLUMNS: Record<keyof Fines, "fineLpl" | "fineRoundFedt" | "fineTotalFedt" | "finePlacement"> = {
  lpl: "fineLpl",
  roundFedt: "fineRoundFedt",
  totalFedt: "fineTotalFedt",
  placement: "finePlacement",
};

/** Finite, 0 <= amount <= 1_000_000, at most 2 decimals. */
function isValidAmount(value: unknown): value is number {
  if (typeof value !== "number" || !Number.isFinite(value)) return false;
  if (value < 0 || value > MAX_AMOUNT) return false;
  const ore = value * 100;
  return Math.abs(ore - Math.round(ore)) < 1e-6;
}

function isNullableAmount(value: unknown): value is number | null {
  return value === null || isValidAmount(value);
}

function errorResponse(message: string, status = 400) {
  return NextResponse.json({ error: message }, { status });
}

interface JointPayoutInput {
  roundId: string;
  amount: number | null;
}

interface IndividualPayoutInput {
  roundId: string;
  userId: string;
  amount: number | null;
}

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  await requireAdmin();
  const { id } = await params;

  if (!UUID_RE.test(id)) return errorResponse("Sæson ikke fundet", 404);

  const result = await loadSeasonAccounting(id);
  if (!result) return errorResponse("Sæson ikke fundet", 404);

  return NextResponse.json({ data: result });
}

export async function PUT(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  await requireAdmin();
  const { id } = await params;

  if (!UUID_RE.test(id)) return errorResponse("Sæson ikke fundet", 404);

  let body: {
    fines?: Partial<Fines>;
    jointPayouts?: JointPayoutInput[];
    individualPayouts?: IndividualPayoutInput[];
  };
  try {
    body = await request.json();
  } catch {
    return errorResponse("Ugyldig forespørgsel");
  }
  if (!body || typeof body !== "object") return errorResponse("Ugyldig forespørgsel");

  const season = await prisma.season.findUnique({
    where: { id },
    select: {
      id: true,
      rounds: {
        select: {
          id: true,
          groupCoupon: { select: { id: true, status: true, submittedAt: true } },
        },
      },
    },
  });
  if (!season) return errorResponse("Sæson ikke fundet", 404);

  const roundsById = new Map(season.rounds.map((r) => [r.id, r]));

  // Validate fines
  const fineUpdates: Partial<Record<(typeof FINE_COLUMNS)[keyof Fines], number>> = {};
  if (body.fines !== undefined) {
    if (typeof body.fines !== "object" || body.fines === null) {
      return errorResponse("Ugyldige bøder");
    }
    for (const key of FINE_KEYS) {
      const value = body.fines[key];
      if (value === undefined) continue;
      if (!isValidAmount(value)) return errorResponse("Ugyldigt beløb");
      fineUpdates[FINE_COLUMNS[key]] = value;
    }
  }

  // Validate joint payouts
  const jointPayouts = body.jointPayouts ?? [];
  if (!Array.isArray(jointPayouts)) return errorResponse("Ugyldige fælleskupon-udbetalinger");
  const seenJointRounds = new Set<string>();
  for (const entry of jointPayouts) {
    if (!entry || typeof entry.roundId !== "string") return errorResponse("Ugyldig runde");
    if (!isNullableAmount(entry.amount)) return errorResponse("Ugyldigt beløb");
    const round = roundsById.get(entry.roundId);
    if (!round) return errorResponse("Runden hører ikke til sæsonen");
    if (!round.groupCoupon) return errorResponse("Runden har ingen fælleskupon");
    // Same finality rule as the loader: only a final or submitted coupon can pay out.
    const coupon = round.groupCoupon;
    const isFinal = coupon.status === "final" || coupon.submittedAt !== null;
    if (entry.amount && !isFinal) return errorResponse("Fælleskuponen er ikke endelig");
    if (seenJointRounds.has(entry.roundId)) return errorResponse("Dublerede poster");
    seenJointRounds.add(entry.roundId);
  }

  // Validate individual payouts
  const individualPayouts = body.individualPayouts ?? [];
  if (!Array.isArray(individualPayouts)) {
    return errorResponse("Ugyldige enkeltkupon-udbetalinger");
  }
  const seenIndividualKeys = new Set<string>();
  for (const entry of individualPayouts) {
    if (!entry || typeof entry.roundId !== "string" || typeof entry.userId !== "string") {
      return errorResponse("Ugyldig post");
    }
    if (!isNullableAmount(entry.amount)) return errorResponse("Ugyldigt beløb");
    if (!roundsById.has(entry.roundId)) return errorResponse("Runden hører ikke til sæsonen");
    if (!UUID_RE.test(entry.userId)) return errorResponse("Ukendt bruger", 400);
    const key = `${entry.roundId}:${entry.userId}`;
    if (seenIndividualKeys.has(key)) return errorResponse("Dublerede poster");
    seenIndividualKeys.add(key);
  }

  if (individualPayouts.length > 0) {
    const userIds = [...new Set(individualPayouts.map((p) => p.userId))];
    const users = await prisma.user.findMany({
      where: { id: { in: userIds } },
      select: { id: true },
    });
    if (users.length !== userIds.length) return errorResponse("Ukendt bruger");
  }

  const operations = [
    ...(Object.keys(fineUpdates).length > 0
      ? [prisma.season.update({ where: { id }, data: fineUpdates })]
      : []),
    ...jointPayouts.map((entry) =>
      prisma.groupCoupon.update({
        where: { roundId: entry.roundId },
        data: { payout: entry.amount ? entry.amount : null },
      })
    ),
    ...individualPayouts.map((entry) =>
      entry.amount
        ? prisma.couponPayout.upsert({
            where: { roundId_userId: { roundId: entry.roundId, userId: entry.userId } },
            create: { roundId: entry.roundId, userId: entry.userId, amount: entry.amount },
            update: { amount: entry.amount },
          })
        : prisma.couponPayout.deleteMany({
            where: { roundId: entry.roundId, userId: entry.userId },
          })
    ),
  ];

  await prisma.$transaction(operations);

  const result = await loadSeasonAccounting(id);
  if (!result) return errorResponse("Sæson ikke fundet", 404);

  return NextResponse.json({ data: result });
}
