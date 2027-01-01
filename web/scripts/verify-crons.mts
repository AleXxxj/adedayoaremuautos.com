/**
 * Every scheduled job in vercel.json must be reachable on the vercel.app
 * address, because that is where Vercel calls it and it does not follow
 * redirects.
 */
import { existsSync, readFileSync } from "node:fs";
import { NextRequest } from "next/server";

process.env.CANONICAL_HOST_REDIRECT = "1";
process.env.NEXT_PUBLIC_SITE_URL = "https://www.adedayoaremuautos.com";
process.env.VERCEL_ENV = "production";
const { proxy } = await import("../src/proxy");

let failed = 0;
const check = (name: string, ok: boolean) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${name}`);
  if (!ok) failed++;
};
const call = (path: string) => {
  const host = "adedayoaremuautos-com.vercel.app";
  return proxy(new NextRequest(`https://${host}${path}`, { headers: { host } }));
};

const { crons } = JSON.parse(readFileSync("vercel.json", "utf8")) as {
  crons: { path: string }[];
};
check("vercel.json lists scheduled jobs", crons.length > 0);
for (const { path } of crons) {
  check(`${path} has a route`, existsSync(`src/app${path}/route.ts`));
  check(`${path} is not redirected`, (await call(path)).headers.get("location") === null);
}
for (const path of ["/us", "/api/partner/session", "/api/cronies"]) {
  const res = await call(path);
  check(
    `${path} still goes to the main address`,
    res.status === 308 &&
      res.headers.get("location") === `https://www.adedayoaremuautos.com${path}`,
  );
}

console.log(failed ? `\n${failed} failed` : "\nAll passed");
process.exit(failed ? 1 : 0);
