// Record every SOL-quoted pump.fun trade we see (bonding curve, plus PumpSwap trades of watched
// pools) to data/trades_raw/YYYY-MM-DD.csv, so the lab can compute wallet statistics ("buyer
// quality") at any past moment using only what was known then. Finished days are gzipped.
//   columns: t,mint,wallet,side,sol,tokens,mcap,venue   (side b/s, venue c = curve, a = PumpSwap)
import { createReadStream, createWriteStream, existsSync, mkdirSync, appendFile, readdirSync, unlinkSync } from "node:fs";
import { pipeline } from "node:stream/promises";
import { createGzip } from "node:zlib";
import { log } from "./log";
import { mcapSol, toSol } from "./pump/curve";
import type { TradeEvent } from "./pump/events";

const DIR = "data/trades_raw";
const HEADER = "t,mint,wallet,side,sol,tokens,mcap,venue\n";

export class RawTradeRecorder {
  private buf: string[] = [];
  private day = "";

  constructor() {
    mkdirSync(DIR, { recursive: true });
    setInterval(() => this.flush(), 2_000).unref();
    void this.compressOldDays();
  }

  onTrade(t: TradeEvent, venue: "c" | "a"): void {
    this.buf.push(
      `${Date.now()},${t.mint},${t.user},${t.isBuy ? "b" : "s"},${toSol(t.solAmount).toFixed(6)},${t.tokenAmount},` +
        `${mcapSol(t.virtualSolReserves, t.virtualTokenReserves).toFixed(2)},${venue}`,
    );
  }

  flush(): void {
    if (!this.buf.length) return;
    const day = new Date().toISOString().slice(0, 10);
    const file = `${DIR}/${day}.csv`;
    const data = (existsSync(file) ? "" : HEADER) + this.buf.join("\n") + "\n";
    this.buf = [];
    appendFile(file, data, () => {});
    if (this.day && this.day !== day) void this.compressOldDays();
    this.day = day;
  }

  /** gzip every finished day (anything but today's file). */
  private async compressOldDays(): Promise<void> {
    const today = new Date().toISOString().slice(0, 10);
    for (const f of readdirSync(DIR)) {
      if (!f.endsWith(".csv") || f.startsWith(today)) continue;
      const src = `${DIR}/${f}`;
      try {
        await pipeline(createReadStream(src), createGzip(), createWriteStream(`${src}.gz`));
        unlinkSync(src);
        log.info(`raw trades: compressed ${f}`);
      } catch (e: any) {
        log.warn(`raw trades: could not compress ${f}: ${e.message}`);
      }
    }
  }
}
