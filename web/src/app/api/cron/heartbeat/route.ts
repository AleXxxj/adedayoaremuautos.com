import { NextResponse, type NextRequest } from "next/server";
import { timingSafeEqual } from "node:crypto";

export const dynamic = "force-dynamic";

/** Locked to the scheduler, the same way the other scheduled jobs are. */
function authorised(request: NextRequest): boolean {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret) return false;
  const a = Buffer.from(request.headers.get("authorization") ?? "");
  const b = Buffer.from(`Bearer ${secret}`);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Proof that the scheduler is running. It writes one log line and does
 * nothing else.
 *
 * A scheduled job that never starts leaves no error behind: on January 1, 2027
 * every job showed as Active and none of them ran. If these lines stop, the
 * rental reminders and the weekly digest have stopped too.
 */
export async function GET(request: NextRequest) {
  if (!authorised(request)) return NextResponse.json({ ok: false }, { status: 401 });
  console.log(`[cron] heartbeat, called by ${request.headers.get("user-agent") ?? "unknown"}`);
  return NextResponse.json({ ok: true });
}
