// Sends SOL from a wallet whose key is saved on the website (data/web/trade.json), never printing the key.
//   npx tsx src/send.ts <to-address> <amount-SOL | max> [--user friend] [--rpc URL] [--yes]
// Without --yes it only shows what it would do. "max" sends everything except the fee.
import "dotenv/config";
import { readFileSync } from "node:fs";
import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram, Transaction, sendAndConfirmTransaction } from "@solana/web3.js";
import bs58 from "bs58";

const args = process.argv.slice(2);
const flag = (n: string) => { const i = args.indexOf(n); return i >= 0 ? args.splice(i, 2)[1] : undefined; };
const user = flag("--user") ?? "friend";
const rpc = flag("--rpc");
const yes = args.includes("--yes");
const [toRaw, amountRaw] = args.filter((a) => a !== "--yes");
if (!toRaw || !amountRaw) {
  console.log("usage: npx tsx src/send.ts <to-address> <amount-SOL | max> [--user friend] [--rpc URL] [--yes]");
  process.exit(1);
}

async function main() {
const conf = JSON.parse(readFileSync("data/web/trade.json", "utf8"))[user];
if (!conf?.key) throw new Error(`no wallet saved on the site for user "${user}"`);
const from = Keypair.fromSecretKey(bs58.decode(conf.key));
let to: PublicKey;
try { to = new PublicKey(toRaw); } catch { throw new Error(`not a valid Solana address: ${toRaw}`); }
if (to.equals(from.publicKey)) throw new Error("the receiving address is the sending wallet itself");

const http = rpc || process.env.RPC_HTTP_URL || (process.env.RPC_WS_URL || "wss://api.mainnet-beta.solana.com").replace(/^ws/, "http");
const conn = new Connection(http, "confirmed");

const FEE = 5000; // lamports, one signature
const balance = await conn.getBalance(from.publicKey);
const lamports = amountRaw === "max" ? balance - FEE : Math.round(Number(amountRaw) * LAMPORTS_PER_SOL);
if (!Number.isFinite(lamports) || lamports <= 0) throw new Error(`bad amount: ${amountRaw}`);
if (lamports + FEE > balance) throw new Error(`not enough SOL: balance ${balance / LAMPORTS_PER_SOL}, need ${(lamports + FEE) / LAMPORTS_PER_SOL}`);
if (!(await conn.getAccountInfo(to)) && lamports < 890_880)
  throw new Error("the receiving wallet is empty, so it must get at least 0.00089088 SOL (rent minimum)");

console.log(`from:    ${from.publicKey.toBase58()}  (balance ${balance / LAMPORTS_PER_SOL} SOL)`);
console.log(`to:      ${to.toBase58()}`);
console.log(`amount:  ${lamports / LAMPORTS_PER_SOL} SOL  (+ ${FEE / LAMPORTS_PER_SOL} fee)`);
if (!yes) {
  console.log("\nPreview only. Add --yes to send.");
  process.exit(0);
}
const tx = new Transaction().add(SystemProgram.transfer({ fromPubkey: from.publicKey, toPubkey: to, lamports }));
const sig = await sendAndConfirmTransaction(conn, tx, [from]);
console.log(`\nsent: https://solscan.io/tx/${sig}`);
}

main().catch((e) => { console.error(`error: ${e.message}`); process.exit(1); });
