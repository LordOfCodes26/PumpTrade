// The creator of every token launched in the raw trade log, read from its bonding curve account
// (100 accounts per getMultipleAccounts call), for the dev history in python/wallet_scores.py. The
// first buyer is not a reliable stand-in: the dev makes the first buy in only ~40% of launches.
//   node … src/checker/creators.ts      (run by python/wallet_scores.py)
// Appends to data/checker/creators.jsonl ({"mint", "creator"}); mints already there are skipped.
// Launches the checker saw live (data/checker/launches/) are taken from there without a lookup.
import "dotenv/config";
import { bondingCurvePda } from "@pump-fun/pump-sdk";
import { PublicKey } from "@solana/web3.js";
import { appendFileSync, createReadStream, existsSync, readFileSync, readdirSync } from "node:fs";
import { createInterface } from "node:readline";
import { createGunzip } from "node:zlib";

const OUT = "data/checker/creators.jsonl";
const LAUNCH_MCAP = 60; // a first trade below this is a launch (as in wallet_scores.py)
const httpUrl = process.env.RPC_HTTP_URL || (process.env.RPC_WS_URL || "wss://api.mainnet-beta.solana.com").replace(/^ws/, "http");

async function rpc(method: string, params: unknown[]): Promise<any> {
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetch(httpUrl, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
        signal: AbortSignal.timeout(20_000),
      });
      const j: any = await res.json();
      if (j.error) throw new Error(j.error.message);
      return j.result;
    } catch (e) {
      if (attempt >= 5) throw e;
      await new Promise((r) => setTimeout(r, 2_000 * (attempt + 1)));
    }
  }
}

async function main(): Promise<void> {
  const known = new Map<string, string>();
  if (existsSync(OUT)) {
    for (const line of readFileSync(OUT, "utf8").split("\n")) {
      if (line) try { const o = JSON.parse(line); known.set(o.mint, o.creator); } catch { /* partial line */ }
    }
  }
  const add = (mint: string, creator: string) => {
    if (known.has(mint)) return;
    known.set(mint, creator);
    appendFileSync(OUT, JSON.stringify({ mint, creator }) + "\n");
  };
  const dir = "data/checker/launches";
  for (const f of existsSync(dir) ? readdirSync(dir) : []) {
    for (const line of readFileSync(`${dir}/${f}`, "utf8").split("\n")) {
      if (line) try { const l = JSON.parse(line); add(l.mint, l.creator); } catch { /* partial line */ }
    }
  }

  // launches in the raw log: tokens whose first trade is a curve buy below LAUNCH_MCAP
  const first = new Map<string, boolean>();
  for (const f of readdirSync("data/trades_raw").filter((x) => /\.csv(\.gz)?$/.test(x)).sort()) {
    const input = f.endsWith(".gz") ? createReadStream(`data/trades_raw/${f}`).pipe(createGunzip()) : createReadStream(`data/trades_raw/${f}`);
    for await (const line of createInterface({ input, crlfDelay: Infinity })) {
      const c = line.split(",");
      if (c.length !== 8 || first.has(c[1]) || c[0] === "t") continue;
      first.set(c[1], c[3] === "b" && c[7] === "c" && Number(c[6]) <= LAUNCH_MCAP);
    }
  }
  const todo = [...first].filter(([m, launch]) => launch && !known.has(m)).map(([m]) => m);
  console.log(`creators: ${known.size} known, ${todo.length} to look up`);

  let found = 0;
  for (let i = 0; i < todo.length; i += 100) {
    const batch = todo.slice(i, i + 100);
    const pdas = batch.map((m) => bondingCurvePda(new PublicKey(m)).toBase58());
    const res = await rpc("getMultipleAccounts", [pdas, { encoding: "base64", dataSlice: { offset: 0, length: 81 } }]).catch(() => null);
    for (let j = 0; j < batch.length; j++) {
      const data = res?.value?.[j]?.data?.[0];
      if (!data) continue;
      try {
        // first fields of BondingCurve: 5 u64 reserves/supply, complete (bool), creator (pubkey)
        const buf = Buffer.from(data, "base64");
        add(batch[j], new PublicKey(buf.subarray(49, 81)).toBase58());
        found++;
      } catch {
        // unexpected layout: skip
      }
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  console.log(`creators: ${found} looked up -> ${OUT}`);
}

main().catch((e) => {
  console.log(`creators: ${e.message}`);
  process.exit(1);
});
