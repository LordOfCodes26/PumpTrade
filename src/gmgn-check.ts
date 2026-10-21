// Quick GMGN lookups (needs GMGN_API_KEY).
//   npm run gmgn -- wallet <address>     profit and loss over 7d / 30d / all, plus trading stats
//   npm run gmgn -- token <mint>         security checks and top holders
//   npm run gmgn -- raw <gmgn-cli args>  any gmgn-cli command, e.g. raw market trending --chain sol --interval 1h
import "dotenv/config";
import { gmgn, hasGmgnKey } from "./gmgn";

const show = (title: string, data: unknown) => {
  console.log(`\n== ${title}`);
  console.log(JSON.stringify(data, null, 2).split("\n").slice(0, 80).join("\n"));
};

async function main(): Promise<void> {
  const [cmd, ...rest] = process.argv.slice(2);
  if (!hasGmgnKey()) {
    console.error("GMGN_API_KEY is not set. Add it to .env (or ~/.config/gmgn/.env) first.");
    process.exit(1);
  }
  if (cmd === "wallet" && rest[0]) {
    for (const period of ["7d", "30d", "all"]) {
      show(`profits ${period}`, await gmgn(["portfolio", "profits", "--chain", "sol", "--wallet", rest[0], "--period", period]));
    }
    show("stats", await gmgn(["portfolio", "stats", "--chain", "sol", "--wallet", rest[0]]));
  } else if (cmd === "token" && rest[0]) {
    show("security", await gmgn(["token", "security", "--chain", "sol", "--address", rest[0]]));
    show("holders", await gmgn(["token", "holders", "--chain", "sol", "--address", rest[0], "--limit", "20"]));
  } else if (cmd === "raw" && rest.length) {
    show(rest.join(" "), await gmgn(rest));
  } else {
    console.log("usage: npm run gmgn -- wallet <address> | token <mint> | raw <gmgn-cli args>");
  }
}

main().catch((e) => {
  console.error(`gmgn error: ${e.message}`);
  process.exit(1);
});
