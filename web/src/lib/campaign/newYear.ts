import "server-only";
import { and, eq, gte, ne, sql } from "drizzle-orm";
import { db } from "@/db";
import { campaigns, newsletterSubscribers, pushSubscriptions } from "@/db/schema";
import type { MarketCode } from "@/lib/market";
import { pushToMarket, type PushPayload } from "@/lib/push/send";
import { sendNextBatch, snapshotAudience } from "./send";

/**
 * The New Year greeting for 2027, sent once at midnight in each market.
 *
 * One-time code: every window below is a fixed moment, so after January 1,
 * 2027 the job finds nothing due and sends nothing. It can be deleted then,
 * together with its route and its four lines in vercel.json.
 *
 * The words were approved by the business before they were put here.
 *
 * The campaign id is fixed rather than random. Inserting it is the claim: the
 * primary key lets exactly one run create it, so a second run (the backup ten
 * minutes later, or a scheduler that fires twice) cannot send again.
 */
export interface Greeting {
  id: string;
  market: MarketCode;
  from: Date;
  until: Date;
  subject: string;
  body: string;
  push: PushPayload | null;
}

export const GREETINGS: Greeting[] = [
  {
    id: "2027a000-0000-4000-8000-000000000001",
    market: "ng",
    // Midnight in Lagos.
    from: new Date("2026-12-31T23:00:00Z"),
    until: new Date("2027-01-01T02:00:00Z"),
    subject: "Happy New Year! 2027 don land",
    body: [
      "Happy New Year from all of us at Adedayo Aremu Autos!",
      "Thank you for being with us in 2026. In 2027, may your road be smooth, your fuel last long, and go-slow never catch you when you're already late.",
      "May every journey you start this year end in good news.",
      "Drive safe, and greet the family for us.\nAdedayo and the team",
    ].join("\n\n"),
    push: null,
  },
  {
    id: "2027a000-0000-4000-8000-000000000002",
    market: "us",
    // Midnight in Greensboro.
    from: new Date("2027-01-01T05:00:00Z"),
    until: new Date("2027-01-01T08:00:00Z"),
    subject: "2027 just pulled into the driveway",
    body: [
      "Happy New Year from all of us at Adedayo Aremu Autos!",
      "Thank you for riding with us in 2026. For the year ahead, we wish you green lights, short lines at the gas station, and a parking spot right by the door.",
      "May your check engine light stay off all year. And if it doesn't, you know where to find us.",
      "Got two minutes and a little competition in you? Play one of our car games and send it to a friend: https://www.adedayoaremuautos.com/us/guides",
      "Drive safe tonight,\nAdedayo and the team",
    ].join("\n\n"),
    push: {
      title: "Happy New Year! 2027 just pulled in",
      body: "Wishing you green lights and a check engine light that stays off all year. From all of us at Adedayo Aremu Autos.",
      url: "/us",
      tag: "new-year-2027",
    },
  },
];

export const greetingDue = (now: Date): Greeting | null =>
  GREETINGS.find((g) => now >= g.from && now < g.until) ?? null;

/** What would go out, without sending anything. */
export async function greetingCheck(database: typeof db = db) {
  const out = [];
  for (const g of GREETINGS) {
    const [s] = await database
      .select({ n: sql<number>`count(*)::int` })
      .from(newsletterSubscribers)
      .where(
        and(
          eq(newsletterSubscribers.marketCode, g.market),
          sql`${newsletterSubscribers.unsubscribedAt} is null`,
        ),
      );
    const [d] = await database
      .select({ n: sql<number>`count(*)::int` })
      .from(pushSubscriptions)
      .where(eq(pushSubscriptions.marketCode, g.market));
    out.push({
      market: g.market,
      at: g.from.toISOString(),
      emails: s.n,
      notifications: g.push ? d.n : 0,
    });
  }
  return {
    greetings: out,
    emailReady: Boolean(process.env.RESEND_API_KEY),
    pushReady: Boolean(
      process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY,
    ),
  };
}

export async function runNewYear(
  now: Date,
  deps: {
    database?: typeof db;
    sendPush?: typeof pushToMarket;
    sendEmail?: typeof sendNextBatch;
  } = {},
) {
  const database = deps.database ?? db;
  const sendPush = deps.sendPush ?? pushToMarket;
  const sendEmail = deps.sendEmail ?? sendNextBatch;

  const g = greetingDue(now);
  if (!g) return { skipped: "Nothing is due now." };

  // Somebody may have sent the same words by hand from the Broadcasts screen.
  const [byHand] = await database
    .select({ id: campaigns.id })
    .from(campaigns)
    .where(
      and(
        eq(campaigns.marketCode, g.market),
        eq(campaigns.subject, g.subject),
        ne(campaigns.id, g.id),
        gte(campaigns.createdAt, new Date(g.from.getTime() - 24 * 60 * 60 * 1000)),
      ),
    )
    .limit(1);
  if (byHand) return { market: g.market, skipped: "Already sent by hand." };

  const claimed = await database
    .insert(campaigns)
    .values({
      id: g.id,
      marketCode: g.market,
      subject: g.subject,
      body: g.body,
      status: "sending",
      createdByEmail: "New Year greeting",
      startedAt: now,
    })
    .onConflictDoNothing()
    .returning({ id: campaigns.id });
  const first = claimed.length === 1;

  if (!first) {
    const [row] = await database
      .select({ status: campaigns.status, startedAt: campaigns.startedAt })
      .from(campaigns)
      .where(eq(campaigns.id, g.id));
    if (row?.status !== "sending") return { market: g.market, skipped: "Already sent." };
    // Still being sent by the first run. Only the later backup may pick it up.
    if (!row.startedAt || now.getTime() - row.startedAt.getTime() < 5 * 60 * 1000) {
      return { market: g.market, skipped: "Being sent now." };
    }
  }

  // Only the run that made the claim notifies: a push has no ledger, so a
  // repeat could not tell who had already been told.
  let push = null;
  if (first && g.push) {
    try {
      push = await sendPush(g.market, g.push, database);
    } catch (e) {
      push = { sent: 0, failed: 0, pruned: 0, error: e instanceof Error ? e.message : String(e) };
    }
  }

  // Safe to repeat: one row per person, and only pending rows are sent.
  const recipients = await snapshotAudience(g.id, g.market, database);
  const email = await sendEmail(g.id, database);
  console.log(
    `[new-year] ${g.market}: ${recipients} on the list, ${email.sent} sent, ` +
      `${email.failed} failed, push ${push ? push.sent : "off"}`,
  );
  return { market: g.market, recipients, email, push };
}
