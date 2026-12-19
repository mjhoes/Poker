/**
 * The phone session header shows only what the machine's name doesn't already say. Default names already read
 * "8/5 Jacks or Better · $1", so they need nothing more; a custom name ("Bellagio bar top") gets the pay table and coin.
 * The pay table and meter below show the bet, lines and credits, so those stay out.
 */
export function phoneSessionMeta(name: string, parts: { paytable: string; denomination: string; switchedPaytable?: string }): string {
  const items = [
    parts.switchedPaytable ? `${parts.switchedPaytable} (this hand)` : mentions(name, parts.paytable) ? "" : parts.paytable,
    mentions(name, parts.denomination) ? "" : parts.denomination,
  ];
  return items.filter(Boolean).join(" · ");
}

/** Whole-value match, ignoring case: "$1" is in "Jacks · $1" but not in "Jacks · $10" or "Jacks · $1.50". */
function mentions(name: string, value: string) {
  const escaped = value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`${escaped}(?![\\d.])`, "i").test(name);
}
