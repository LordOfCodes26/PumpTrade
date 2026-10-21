// GMGN OpenAPI via the official gmgn-cli (npm "gmgn-cli", github.com/GMGNAI/gmgn-skills).
// Credentials: GMGN_API_KEY (read-only data) and GMGN_PRIVATE_KEY (Ed25519 request-signing key,
// only for trading), read by gmgn-cli from ~/.config/gmgn/.env or the project .env.
// Calls are queued and spaced out: the free plan allows only a small request rate, and requests
// during a cooldown extend GMGN's ban.
import { execFile } from "node:child_process";
import { log } from "./log";

const CLI = require.resolve("gmgn-cli/dist/index.js");
const MIN_GAP_MS = Number(process.env.GMGN_MIN_GAP_MS ?? 1_500);

let last = 0;
let chain: Promise<unknown> = Promise.resolve();

/** Run one gmgn-cli command (e.g. ["portfolio", "profits", "--chain", "sol", ...]) and parse its JSON. */
export function gmgn<T = any>(args: string[]): Promise<T> {
  const run = async (): Promise<T> => {
    const wait = last + MIN_GAP_MS - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    last = Date.now();
    return new Promise<T>((resolve, reject) => {
      execFile(process.execPath, [CLI, ...args, "--raw"], { timeout: 30_000, maxBuffer: 20 * 1024 * 1024 }, (err, stdout, stderr) => {
        const out = stdout.trim();
        if (err && !out) return reject(new Error((stderr || err.message).trim().split("\n").slice(-1)[0]));
        try {
          resolve(JSON.parse(out.split("\n").filter(Boolean).at(-1)!) as T);
        } catch {
          reject(new Error(`gmgn: unexpected output: ${(stderr || out).slice(0, 200)}`));
        }
      });
    });
  };
  const p = chain.then(run, run);
  chain = p.catch((e) => log.debug(`gmgn: ${e.message}`));
  return p;
}

export const hasGmgnKey = (): boolean => Boolean(process.env.GMGN_API_KEY);
