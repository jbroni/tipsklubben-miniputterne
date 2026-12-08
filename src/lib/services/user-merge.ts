import { prisma } from "@/lib/prisma";
import { Prisma } from "@prisma/client";
import type { User, Role } from "@prisma/client";
import type { ServiceResult } from "./result";
import { isHistoricPlaceholder } from "@/lib/historic-users";

/** Raised when a prediction is inserted for the source user between the move and delete. */
class MergeRaceError extends Error {
  constructor() {
    super("Prediction inserted during merge window");
    this.name = "MergeRaceError";
  }
}

/** Privilege order used when merging: guest < member < admin. */
const ROLE_RANK: Record<Role, number> = { guest: 0, member: 1, admin: 2 };

function higherRole(a: Role, b: Role): Role {
  return ROLE_RANK[a] > ROLE_RANK[b] ? a : b;
}

export async function mergeUsers(input: {
  sourceUserId: string;
  targetUserId: string;
}): Promise<ServiceResult<{ user: User; movedPredictions: number }>> {
  // 1. Check if sourceUserId and targetUserId are different
  if (input.sourceUserId === input.targetUserId) {
    return {
      ok: false,
      code: "INVALID_MERGE",
      message: "Kilde- og målbrugeren kan ikke være den samme",
    };
  }

  // 2. Load both users
  const sourceUser = await prisma.user.findUnique({
    where: { id: input.sourceUserId },
  });

  if (!sourceUser) {
    return {
      ok: false,
      code: "USER_NOT_FOUND",
      message: "Kildebrugeren blev ikke fundet",
    };
  }

  const targetUser = await prisma.user.findUnique({
    where: { id: input.targetUserId },
  });

  if (!targetUser) {
    return {
      ok: false,
      code: "USER_NOT_FOUND",
      message: "Målbrugeren blev ikke fundet",
    };
  }

  // 3. Check if target user is a historic placeholder
  if (isHistoricPlaceholder(targetUser.authId)) {
    return {
      ok: false,
      code: "INVALID_MERGE",
      message: "Målbrugeren kan ikke være en historisk pladsholderkonto",
    };
  }

  // 4. Carried predictions (copied from an earlier round because the member didn't
  // submit) must never block a merge: a real coupon beats a carried one, and when both
  // are carried the target's is kept.
  const [targetRounds, sourceRealRounds] = await Promise.all([
    prisma.prediction.findMany({
      where: { userId: input.targetUserId },
      select: { roundId: true },
      distinct: ["roundId"],
    }),
    prisma.prediction.findMany({
      where: { userId: input.sourceUserId, carriedFromRoundNumber: null },
      select: { roundId: true },
      distinct: ["roundId"],
    }),
  ]);

  await prisma.$transaction([
    prisma.prediction.deleteMany({
      where: {
        userId: input.sourceUserId,
        carriedFromRoundNumber: { not: null },
        roundId: { in: targetRounds.map((r) => r.roundId) },
      },
    }),
    prisma.prediction.deleteMany({
      where: {
        userId: input.targetUserId,
        carriedFromRoundNumber: { not: null },
        roundId: { in: sourceRealRounds.map((r) => r.roundId) },
      },
    }),
  ]);

  // 5. Collision check: ensure both accounts don't have picks in the same matches
  const collisions = await prisma.prediction.findMany({
    where: {
      userId: input.targetUserId,
      match: { predictions: { some: { userId: input.sourceUserId } } },
    },
    select: { round: { select: { roundNumber: true } } },
    distinct: ["roundId"],
  });

  if (collisions.length > 0) {
    const sortedRoundNumbers = collisions
      .map((c) => c.round.roundNumber)
      .sort((a, b) => a - b);

    const roundsText = sortedRoundNumbers.join(", ");
    return {
      ok: false,
      code: "MERGE_COLLISION",
      message: `Begge konti har tips i runde ${roundsText}. Slet den ene kupon først.`,
    };
  }

  // 6. Interactive transaction: reassign records and delete source user
  // Merge must preserve the higher-ranked role (admin > member > guest).
  const mergedRole = higherRole(sourceUser.role, targetUser.role);

  try {
    const movedPredictions = await prisma.$transaction(
      async (tx) => {
        // Lock the source user row to prevent concurrent inserts that reference it via FK.
        // Concurrent insert operations that take a FOR KEY SHARE lock will block until
        // this transaction commits, then fail their FK check if the row is gone.
        await tx.$queryRaw`SELECT id FROM users WHERE id = ${input.sourceUserId}::uuid FOR UPDATE`;

        const moved = await tx.prediction.updateMany({
          where: { userId: input.sourceUserId },
          data: { userId: input.targetUserId },
        });

        await tx.mcpToken.updateMany({
          where: { userId: input.sourceUserId },
          data: { userId: input.targetUserId },
        });

        await tx.groupCoupon.updateMany({
          where: { createdById: input.sourceUserId },
          data: { createdById: input.targetUserId },
        });

        await tx.round.updateMany({
          where: { couponDelegateId: input.sourceUserId },
          data: { couponDelegateId: input.targetUserId },
        });

        await tx.groupCoupon.updateMany({
          where: { submittedById: input.sourceUserId },
          data: { submittedById: input.targetUserId },
        });

        // Payouts are unique per (round_id, user_id). On a conflict keep the target's
        // row and drop the source's, mirroring how carried predictions are resolved.
        const targetPayoutRounds = await tx.couponPayout.findMany({
          where: { userId: input.targetUserId },
          select: { roundId: true },
        });
        await tx.couponPayout.deleteMany({
          where: {
            userId: input.sourceUserId,
            roundId: { in: targetPayoutRounds.map((r) => r.roundId) },
          },
        });
        await tx.couponPayout.updateMany({
          where: { userId: input.sourceUserId },
          data: { userId: input.targetUserId },
        });

        await tx.userIdentity.updateMany({
          where: { userId: input.sourceUserId },
          data: { userId: input.targetUserId },
        });

        if (!isHistoricPlaceholder(sourceUser.authId)) {
          await tx.userIdentity.create({
            data: {
              authId: sourceUser.authId,
              email: sourceUser.email,
              userId: input.targetUserId,
            },
          });
        }

        if (mergedRole !== targetUser.role) {
          await tx.user.update({
            where: { id: input.targetUserId },
            data: { role: mergedRole },
          });
        }

        // Guard: a coupon submitted for the source between the move above and the
        // delete below would be cascade-deleted silently. Abort instead. The FOR UPDATE
        // lock above is what actually closes this window; this count is a backstop.
        const straggling = await tx.prediction.count({
          where: { userId: input.sourceUserId },
        });
        if (straggling > 0) throw new MergeRaceError();

        await tx.user.delete({
          where: { id: input.sourceUserId },
        });

        return moved.count;
      },
      { timeout: 20000 }
    );

    // Reflect the merged role in the response
    const finalUser =
      mergedRole !== targetUser.role
        ? { ...targetUser, role: mergedRole }
        : targetUser;

    return {
      ok: true,
      data: {
        user: finalUser,
        movedPredictions,
      },
    };
  } catch (error) {
    // Handle race condition: prediction inserted during merge window
    if (error instanceof MergeRaceError) {
      return {
        ok: false,
        code: "MERGE_RACE",
        message: "Der blev afgivet tips på kontoen under sammenlægningen. Intet blev ændret — prøv igen.",
      };
    }

    // Detect Prisma unique-constraint violation (P2002) and narrow the mapping.
    // error.meta.target can be either an array of column names or a constraint name string.
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === "P2002"
    ) {
      const target = error.meta?.target;
      const targetText = Array.isArray(target)
        ? target.join(",")
        : String(target ?? "");

      // Check if the violation involves auth_id (user_identities unique constraint)
      if (targetText.includes("auth_id")) {
        return {
          ok: false,
          code: "INVALID_MERGE",
          message: "Det tidligere login er allerede registreret på et andet medlem, så sammenlægningen blev ikke fuldført.",
        };
      }

      // Check if the violation involves prediction columns (unique constraint is on user_id, match_id).
      // Require both to be present to avoid mis-mapping a future unique constraint on different columns.
      if (
        targetText.includes("user_id") &&
        targetText.includes("match_id")
      ) {
        return {
          ok: false,
          code: "MERGE_COLLISION",
          message: "Begge konti har tips på nogle af de samme kampe. Slet den ene kupon først.",
        };
      }

      // Unknown P2002: return a generic error message without rethrowing
      return {
        ok: false,
        code: "MERGE_COLLISION",
        message: "Sammenlægningen kunne ikke gennemføres på grund af en konflikt i databasen. Intet blev ændret.",
      };
    }

    // Rethrow any other error
    throw error;
  }
}
