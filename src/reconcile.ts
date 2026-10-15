// The public WebSocket drops now and then; a leader sell made during a gap is never seen.
// For positions that follow a leader, ask the chain directly whether the leader still holds.
import { log } from "./log";

/** Leader's token balance for a mint (base units), or null if the RPC call failed. */
export async function tokenBalance(httpUrl: string, owner: string, mint: string): Promise<bigint | null> {
  try {
    const res = await fetch(httpUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0", id: 1, method: "getTokenAccountsByOwner",
        params: [owner, { mint }, { encoding: "jsonParsed", commitment: "confirmed" }],
      }),
    });
    const body: any = await res.json();
    if (!body.result) return null;
    let total = 0n;
    for (const a of body.result.value) total += BigInt(a.account.data.parsed.info.tokenAmount.amount);
    return total;
  } catch (e: any) {
    log.debug(`balance check failed: ${e.message}`);
    return null;
  }
}
