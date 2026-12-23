import { NOT_ADMIN_ERR_MSG, UNAUTHED_ERR_MSG } from '@shared/const';
import { initTRPC, TRPCError } from "@trpc/server";
import superjson from "superjson";
import type { TrpcContext } from "./context";

/** Why a request was refused by a limit, and when it is worth asking again. */
export class RateLimitedCause extends Error {
  constructor(readonly retryAfterSeconds: number) {
    super("rate limited");
    this.name = "RateLimitedCause";
  }
}

const t = initTRPC.context<TrpcContext>().create({
  transformer: superjson,
  /**
   * Error shape sent to browsers. Carries the stable code plus the request
   * correlation ID so a user-visible failure can be traced in server logs.
   * Strips stack traces unconditionally — tRPC's default formatter includes
   * them outside production, and they must never reach users.
   */
  errorFormatter: ({ shape, ctx, error }) => {
    const { stack: _stripped, ...safeData } = shape.data;
    return {
      ...shape,
      data: {
        ...safeData,
        correlationId: ctx?.requestId ?? null,
        ...(error.cause instanceof RateLimitedCause ? { retryAfterSeconds: error.cause.retryAfterSeconds } : {}),
      },
    };
  },
});

export const router = t.router;
export const publicProcedure = t.procedure;

const requireUser = t.middleware(async opts => {
  const { ctx, next } = opts;

  if (!ctx.user) {
    throw new TRPCError({ code: "UNAUTHORIZED", message: UNAUTHED_ERR_MSG });
  }

  return next({
    ctx: {
      ...ctx,
      user: ctx.user,
    },
  });
});

export const protectedProcedure = t.procedure.use(requireUser);

export const adminProcedure = t.procedure.use(
  t.middleware(async opts => {
    const { ctx, next } = opts;

    if (!ctx.user || ctx.user.role !== 'admin') {
      throw new TRPCError({ code: "FORBIDDEN", message: NOT_ADMIN_ERR_MSG });
    }

    return next({
      ctx: {
        ...ctx,
        user: ctx.user,
      },
    });
  }),
);
