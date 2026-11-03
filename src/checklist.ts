// "Does this coin look safe to buy?" — a short red / green list from the token summary.
// The checks come from the labs: python/bundlelab.py (bundles still holding hurt later buyers),
// python/signals.py (dump risk), python/copyfilter.py (real copy trades: tokens with few holders,
// a sold-out dev or a holding bundle did worst). They avoid bad coins; none of them finds good ones.
import type { Summary } from "./checker/tokens";

export interface Check {
  key: "dev" | "bundle" | "whale" | "risk" | "holders";
  label: string;
  ok: boolean | null; // null: not known (we did not see the launch, or the model can't judge)
  detail: string;
}

export const CHECKLIST_MAX_BUNDLE_HOLD_PCT = 5;
export const CHECKLIST_MAX_TOP1_PCT = 20;
export const CHECKLIST_MAX_DUMP_RISK = 0.25;
export const CHECKLIST_MIN_HOLDERS = 10;

export function checklist(s: Summary, minHolders = CHECKLIST_MIN_HOLDERS): Check[] {
  const out: Check[] = [];
  const dev = s.dev;
  out.push({
    key: "dev", label: "Dev still holds",
    ok: dev ? !(dev.boughtPct > 0.5 && dev.holdPct < 0.05) : null,
    detail: !dev ? "launch not seen" : dev.boughtPct > 0.5 ? `dev holds ${dev.holdPct.toFixed(1)}% (bought ${dev.boughtPct.toFixed(1)}%)` : "dev did not buy",
  });
  const b = s.bundle;
  out.push({
    key: "bundle", label: `No bundle holding > ${CHECKLIST_MAX_BUNDLE_HOLD_PCT}%`,
    ok: b ? b.holdPct <= CHECKLIST_MAX_BUNDLE_HOLD_PCT : null,
    detail: !b ? "launch not seen" : b.wallets ? `${b.wallets} launch wallets bought ${b.launchPct.toFixed(1)}%, hold ${b.holdPct.toFixed(1)}%` : "no bundle",
  });
  out.push({
    key: "whale", label: `No wallet over ${CHECKLIST_MAX_TOP1_PCT}%`,
    ok: s.holders ? s.top1 <= CHECKLIST_MAX_TOP1_PCT : null,
    detail: s.holders ? `biggest holder ${s.top1.toFixed(1)}%` : "no holders seen",
  });
  out.push({
    key: "risk", label: `Dump risk under ${Math.round(CHECKLIST_MAX_DUMP_RISK * 100)}%`,
    ok: s.dumpRisk === null ? null : s.dumpRisk < CHECKLIST_MAX_DUMP_RISK,
    detail: s.dumpRisk === null ? "model can't judge (old or migrated)" : `${Math.round(s.dumpRisk * 100)}% chance of halving in 5 min`,
  });
  // holders are counted from the trades we saw: a token we met late shows too few, so that is "unknown"
  out.push({
    key: "holders", label: `${minHolders}+ holders`,
    ok: s.holders >= minHolders ? true : s.launchSeen ? false : null,
    detail: `${s.holders} holders seen${s.launchSeen ? "" : " (launch not seen)"}`,
  });
  return out;
}

/** Labels of the failed checks (unknown ones pass). */
export function failedChecks(s: Summary, minHolders = CHECKLIST_MIN_HOLDERS): string[] {
  return checklist(s, minHolders).filter((c) => c.ok === false).map((c) => `${c.label} (${c.detail})`);
}

/** Auto-buy filter: why to skip this coin, or null. `minHolders` 0 = no holder check; unknown checks pass. */
export function autoSkipReason(s: Summary, opt: { checklist: boolean; minHolders: number }): string | null {
  const keys = new Set<Check["key"]>(opt.checklist ? ["dev", "bundle", "whale", "risk"] : []);
  if (opt.minHolders > 0) keys.add("holders");
  const failed = checklist(s, opt.minHolders || CHECKLIST_MIN_HOLDERS).filter((c) => keys.has(c.key) && c.ok === false);
  return failed.length ? `checklist: ${failed.map((c) => c.detail).join(", ")}` : null;
}
