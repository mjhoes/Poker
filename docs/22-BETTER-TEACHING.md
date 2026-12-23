# Better teaching

Status: **in progress**. Six changes that make the app explain itself to a casual player. Each has its own pull request
and fills in its section here.

1. **Units:** mistakes and hold values as a percentage of the bet, with dollars beside. **Built**, below.
2. **One strategy chart:** a single "your strategy chart" choice, starting on Beginner, used everywhere. **Built:** see
   docs/16 and replit.md "Adaptive training, round B".
3. **The rule after a miss:** the chart line that would have found the best hold.
4. **Chart terms:** "type 1", "straight penalty" and the like, explained in the app and on the printed
   strategy. **Built:** `packages/engine/src/chart-terms.ts`; see docs/18 and replit.md "Adaptive training, round B".
5. **Teach, then test:** the Strategy Ladder teaches a line before testing it, and doesn't say which line a hand uses
   until it's answered. **Built:** `training/LadderLesson.tsx`; see docs/16, "Strategy Ladder", and replit.md "Adaptive training, round B".
6. **Header:** its color reaches the screen edges beside an iPhone's notch. **Built** (`styles/layout.css`).

## 1. Units: a percentage of the bet

"Cost 0.733 credits" means little to a player. **"Cost 14.7% of your bet ($0.73)"** does, and it reads the same at a
quarter and at $5, on one line and on ten.

- **What changed units:** what a mistake costs and what a hold is worth, everywhere they appear. What didn't: the
  machine's own amounts (pay table, bet, win, credits, wallets, hand results), which stay in credits as on a machine.
- **Saved data didn't change.** `evLoss`, `evLost` and the rest are still credits; the screen divides by the bet.
- **The bet is that hand's**, not the machine's: credits per line ÷ coins per line. The dollars at the
  table and in the session report cover every line.
- **Format** (`betShare` and `BetShare`, `components/ui/BetShare.tsx`):

  | Amount | Shows |
  |---|---|
  | Usual | one decimal: `14.7%` |
  | A ranked list where different holds would read the same | more decimals for the whole list: two for a percentage, up to four in bets |
  | A cost spread over all hands (Statistics) | three decimals, like the returns beside it |
  | Weakness per real hand | two significant digits: `0.012%` |
  | 1,000% and over | bets: `19.4 × your bet`, `19.4×` in a table |
  | Holds listed or compared, the best worth 1,000% or more | every value, and every part of one, in bets: `15.0×`, `0.7×` |
  | The gap between two holds | always as the verdict writes its cost: `−5.7%` beside `15.0×`, and `−15.4×` only when the gap itself is 1,000% or more |
  | Exactly zero | `0%` |
  | Real, but too small to show | `<0.1%`, never `0%` |

- **The gap is one figure wherever it shows** (verdict, list, analyzer, breakdown, sentence, AI), so one mistake never costs
  two amounts. It can differ by 0.1 from the two values beside it (36.44% and 21.85% read 36.4% and 21.9%, with a gap of
  −14.6%), because each is rounded on its own.
- **A session's cost** is a share of everything bet on its graded hands (`table/SessionCost.tsx`), because the bet can
  change from hand to hand. Free Play has that in its coin-in, less a hand still being played. A drill wagers nothing, so
  it's the bets its hands were graded at, from its saved answers. When neither is known (a drill whose hands were
  archived, a session with no coin-in), only dollars show: no percentage is guessed.
- **Statistics:** "EV lost / 1,000" is now **Cost of mistakes**, a share of all that was bet. Optimal return − cost = the
  return on those hands. A report that mixes denominations still has the percentage, just no dollars. Each pair's "Total
  cost" is its part of the same figure, so the column adds up to it.
- **Statistics' dollars are "per line"** and say so wherever they appear. Statistics counts a ten-line hand as one decision,
  and archived history doesn't keep how many lines were played, so a total over every line can't be exact. A miss that cost
  $7.33 at a ten-line table is "$0.73 per line" there.
- **Casino Pace** says what mistakes cost as a share of your bets too, weighted by the bet (coins × lines × denomination),
  so it agrees with the session's cost beside it. Heuristic cards, Rule Lab and the printed cards say "of your bets".
- **Close Calls:** "within 10% of your bet" is the same saved setting as "0.10 credits per coin".
- **AI:** Explain and the coach get the figures as the player sees them, and one check refuses a reply that
  gives a figure another unit (a percentage as credits, coins, dollars or "× your bet", a count as a percentage), like one
  with a number that isn't in the data. It also refuses a figure said to be what it isn't: the bet (5 coins), the
  denomination (25¢), a hand's pay, an accuracy or a hold's worth given as what a mistake costs, or one hand's cost without
  that hand's name. It reads wording, so it is a guard and no proof; the engine's own figures stand beside the text.
  Explanations saved in the old units are no longer shown (the prompt version is part of their key). Old coach reports are
  kept, because they are the player's history, with a line saying their costs are in credits.
