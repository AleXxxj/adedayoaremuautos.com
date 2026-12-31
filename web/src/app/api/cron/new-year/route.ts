import { NextResponse, type NextRequest } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { greetingCheck, runNewYear } from "@/lib/campaign/newYear";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

/** Locked to the scheduler, the same way the weekly digest is. */
function authorised(request: NextRequest): boolean {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret) return false;
  const a = Buffer.from(request.headers.get("authorization") ?? "");
  const b = Buffer.from(`Bearer ${secret}`);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * The one-time New Year greeting. See src/lib/campaign/newYear.ts.
 *
 * `?check=1` reports what is ready and how many it would reach, and sends
 * nothing.
 */
export async function GET(request: NextRequest) {
  if (!authorised(request)) return NextResponse.json({ ok: false }, { status: 401 });
  if (request.nextUrl.searchParams.has("check")) {
    return NextResponse.json({ ok: true, check: await greetingCheck() });
  }
  return NextResponse.json({ ok: true, result: await runNewYear(new Date()) });
}
