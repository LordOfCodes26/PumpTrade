// The public WebSocket drops now and then; a leader sell made during a gap is never seen.
// For positions that follow a leader, ask the chain directly whether the leader still holds.
import { log } from "./log";

/** Leader's token balance for a mint (base units), or null if the RPC call failed. */
export async function tokenBalance(httpUrl: string, owner: string, mint: string, commitment = "confirmed"): Promise<bigint | null> {
  // The public RPC rate-limits this call per IP; retry a few times before giving up.
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt) await new Promise((r) => setTimeout(r, 1_500 * attempt));
    try {
      const res = await fetch(httpUrl, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0", id: 1, method: "getTokenAccountsByOwner",
          params: [owner, { mint }, { encoding: "jsonParsed", commitment }],
        }),
        signal: AbortSignal.timeout(10_000),
      });
      const body: any = await res.json();
      if (!body.result) {
        if (body.error?.code === 429 || res.status === 429) continue;
        return null;
      }
      let total = 0n;
      for (const a of body.result.value) total += BigInt(a.account.data.parsed.info.tokenAmount.amount);
      return total;
    } catch (e: any) {
      log.debug(`balance check failed: ${e.message}`);
    }
  }
  return null;
}
