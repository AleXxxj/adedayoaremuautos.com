#!/usr/bin/env node
/**
 * The one-time New Year greeting: the right words, market and moment, once.
 * In-memory Postgres; nothing is sent.
 *
 * Run: node --conditions=react-server --import tsx scripts/verify-new-year.mts
 */
import { PGlite } from "@electric-sql/pglite";
import { btree_gist } from "@electric-sql/pglite/contrib/btree_gist";
import { drizzle } from "drizzle-orm/pglite";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

process.env.DATABASE_URL ??= "postgres://unused@localhost:5432/unused";
globalThis.fetch = (async () => {
  throw new Error("network call in a test");
}) as typeof fetch;

const { runNewYear, greetingDue, GREETINGS } = await import("../src/lib/campaign/newYear");
const schema = await import("../src/db/schema");

let failed = 0;
function check(label: string, cond: boolean, detail: unknown = "") {
  if (!cond) failed++;
  console.log(cond ? `  ok   ${label}` : `  FAIL ${label}`, cond ? "" : detail);
}

const here = dirname(fileURLToPath(import.meta.url));
const migrationsDir = join(here, "../src/db/migrations");

async function database() {
  const pg = await PGlite.create({ extensions: { btree_gist } });
  for (const file of readdirSync(migrationsDir).filter((f) => f.endsWith(".sql")).sort()) {
    const statements = readFileSync(join(migrationsDir, file), "utf8")
      .split("--> statement-breakpoint")
      .map((s) => s.trim())
      .filter(Boolean);
    for (const stmt of statements) await pg.exec(stmt);
  }
  await pg.exec(`
    INSERT INTO markets (code, name, currency, locale, timezone, distance_unit) VALUES
      ('us','United States','USD','en-US','America/New_York','mi'),
      ('ng','Nigeria','NGN','en-NG','Africa/Lagos','km');
    INSERT INTO staff (id, email, role) VALUES
      ('99999999-9999-9999-9999-999999999999','owner@example.test','owner');
    INSERT INTO newsletter_subscribers (email, market_code, unsubscribe_token, unsubscribed_at) VALUES
      ('us1@example.test','us','tok-us1',NULL),
      ('us2@example.test','us','tok-us2',NULL),
      ('us3@example.test','us','tok-us3',NULL),
      ('gone@example.test','us','tok-gone',now()),
      ('ng1@example.test','ng','tok-ng1',NULL),
      ('ng2@example.test','ng','tok-ng2',NULL);
    INSERT INTO push_subscriptions (endpoint, p256dh, auth, market_code) VALUES
      ('https://push.example.test/us-a','k','a','us'),
      ('https://push.example.test/us-b','k','a','us'),
      ('https://push.example.test/ng-a','k','a','ng');
  `);
  return { pg, db: drizzle(pg, { schema }) as never };
}


const at = (s: string) => new Date(s);
check("nothing before Lagos midnight", greetingDue(at("2026-12-31T22:59:59Z")) === null);
check("Nigeria at 23:00 UTC", greetingDue(at("2026-12-31T23:00:00Z"))?.market === "ng");
check("nothing between", greetingDue(at("2027-01-01T04:59:59Z")) === null);
check("US at 05:00 UTC", greetingDue(at("2027-01-01T05:00:10Z"))?.market === "us");
check("nothing next year", ["2027-12-31T23:00:00Z", "2028-01-01T05:00:00Z"].every((t) => greetingDue(at(t)) === null));
check("notification fits", GREETINGS.every((g) => !g.push || (g.push.title.length <= 60 && g.push.body.length <= 160)));

const { pg, db } = await database();
const pushes: string[] = [];
const sends: string[] = [];
const deps = {
  database: db,
  sendPush: (async (m: string) => {
    pushes.push(m);
    return { sent: 2, failed: 0, pruned: 0 };
  }) as never,
  sendEmail: (async (id: string) => {
    sends.push(id);
    await pg.query("update campaigns set status='sent' where id=$1", [id]);
    return { attempted: 0, sent: 0, failed: 0, remaining: 0, finished: true };
  }) as never,
};
const who = async (id: string) =>
  (await pg.query<{ email: string }>("select email from campaign_recipients where campaign_id=$1 order by 1", [id])).rows.map((r) => r.email.split("@")[0]).join();

await runNewYear(at("2026-12-31T22:00:00Z"), deps);
check("early run does nothing", sends.length === 0 && pushes.length === 0);
await runNewYear(at("2026-12-31T23:00:05Z"), deps);
check("Nigerian list only", (await who(GREETINGS[0].id)) === "ng1,ng2", await who(GREETINGS[0].id));
check("no Nigerian notification", pushes.length === 0);
await runNewYear(at("2026-12-31T23:10:00Z"), deps);
check("backup run does not repeat", sends.length === 1);
await Promise.all([1, 2].map(() => runNewYear(at("2027-01-01T05:00:05Z"), deps)));
check("US list only, unsubscribed left out", (await who(GREETINGS[1].id)) === "us1,us2,us3", await who(GREETINGS[1].id));
check("two at once notify and email once", pushes.join() === "us" && sends.length === 2, { pushes, sends });
await runNewYear(at("2027-01-01T05:10:00Z"), deps);
check("backup run does not repeat", pushes.length === 1);

const two = await database();
await two.pg.query("insert into campaigns (market_code, subject, body, status, created_at) values ('us',$1,'x','sent','2027-01-01T05:00:00Z')", [GREETINGS[1].subject]);
const r = await runNewYear(at("2027-01-01T05:00:30Z"), { ...deps, database: two.db });
check("respects one sent by hand", "skipped" in r && pushes.length === 1, r);

console.log(failed ? `${failed} failed` : "All passed");
process.exit(failed ? 1 : 0);
