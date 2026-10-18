// Token name / symbol / description / social links. The metadata URI comes from the create event
// when we saw the launch, otherwise from the chain: a Metaplex metadata account (classic SPL
// tokens) or the Token-2022 metadata extension in the mint itself (pump.fun create_v2 tokens).
import { PublicKey } from "@solana/web3.js";

const METAPLEX = new PublicKey("metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s");
const TOKEN_2022 = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";

export interface TokenMetadata {
  name: string;
  symbol: string;
  description: string;
  twitter: string;
  website: string;
  telegram: string;
}

async function accountData(httpUrl: string, address: string): Promise<{ owner: string; data: Buffer } | null> {
  const res = await fetch(httpUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getAccountInfo", params: [address, { encoding: "base64" }] }),
    signal: AbortSignal.timeout(10_000),
  });
  const v = ((await res.json()) as any).result?.value;
  return v ? { owner: v.owner, data: Buffer.from(v.data[0], "base64") } : null;
}

/** Borsh-style string (u32 length + bytes), trailing NULs stripped. */
function readString(buf: Buffer, off: number): [string, number] {
  const len = buf.readUInt32LE(off);
  return [buf.subarray(off + 4, off + 4 + len).toString("utf8").replace(/\0+$/, ""), off + 4 + len];
}

/** name, symbol, uri from the chain. */
async function onChainUri(httpUrl: string, mint: string): Promise<{ name: string; symbol: string; uri: string } | null> {
  const [pda] = PublicKey.findProgramAddressSync([Buffer.from("metadata"), METAPLEX.toBuffer(), new PublicKey(mint).toBuffer()], METAPLEX);
  const meta = await accountData(httpUrl, pda.toBase58());
  if (meta) {
    let off = 1 + 32 + 32; // key, update authority, mint
    const [name, o1] = readString(meta.data, off);
    const [symbol, o2] = readString(meta.data, o1);
    const [uri] = readString(meta.data, o2);
    return { name, symbol, uri };
  }
  const acc = await accountData(httpUrl, mint);
  if (!acc || acc.owner !== TOKEN_2022 || acc.data.length <= 166) return null;
  // Token-2022: 82-byte mint, padding to 165, account type byte, then TLV extensions.
  for (let off = 166; off + 4 <= acc.data.length; ) {
    const type = acc.data.readUInt16LE(off), len = acc.data.readUInt16LE(off + 2);
    if (type === 19) { // TokenMetadata
      let p = off + 4 + 32 + 32; // update authority, mint
      const [name, p1] = readString(acc.data, p);
      const [symbol, p2] = readString(acc.data, p1);
      const [uri] = readString(acc.data, p2);
      return { name, symbol, uri };
    }
    off += 4 + len;
  }
  return null;
}

/** Full metadata, or null if it cannot be found. `uri` from a create event skips the chain lookup. */
export async function fetchTokenMetadata(httpUrl: string, mint: string, known?: { name: string; symbol: string; uri: string }): Promise<TokenMetadata | null> {
  const base = known?.uri ? known : await onChainUri(httpUrl, mint);
  if (!base) return null;
  let j: any = {};
  const cid = base.uri.match(/\/ipfs\/([^/?#]+)/)?.[1];
  try {
    // ipfs.io refuses plain requests now; pump.fun's own gateway serves the same files.
    const res = await fetch(cid ? `https://pump.mypinata.cloud/ipfs/${cid}` : base.uri, { signal: AbortSignal.timeout(8_000) });
    j = await res.json();
  } catch {
    // metadata file unavailable: name and symbol still help
  }
  const s = (v: unknown) => (typeof v === "string" ? v.trim().slice(0, 600) : "");
  return {
    name: s(j.name) || base.name, symbol: s(j.symbol) || base.symbol, description: s(j.description),
    twitter: s(j.twitter), website: s(j.website), telegram: s(j.telegram),
  };
}
