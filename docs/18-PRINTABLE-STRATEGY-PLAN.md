# Printable strategy PDF (F6.3)

Status: **built**. Follows the heuristics round (`17-HEURISTICS-PLAN.md`).

## Decisions (confirmed)

1. **A real PDF file**, made in the browser with pdf-lib and its standard fonts (Helvetica). It works offline and
   looks the same on every device. The library loads only when you ask for a PDF (its own chunk, precached for
   offline use).
2. **Both layouts in one file**: the full chart and your heuristic cards on letter or A4 pages, then a wallet card.
3. **Heuristic cards: the machine's active ones**, mastered included, archived left out.

## What's printed

- **Full pages** (letter where it's the usual size, else A4; you can switch):
  - Title: pay table and tier, wrapped to the page (a custom pay table's name can be 100 characters).
  - The chart's bet (max bet, 5 coins) and its return against perfect play.
  - How to read it: top to bottom, draws don't overlap, and the tie-break rule.
  - **Grouped lines keep the engine's order.** A chart line can group several holds. Each has its own priority, in
    order: the engine plays the first one the hand has, and uses the tie-break rule only between holds of that very
    same name. So they're printed joined by "else", with a note saying to hold the first one your hand has; the wallet
    card has the note in short. The Strategy Ladder's chart on Train uses the same wording
    (`training/chart-text.ts`).
  - The chart in two balanced columns, numbered through. Deuces Wild charts come in sections by deuces held, and lines
    under a section don't repeat the count.
  - "What the terms mean", under the chart: only the terms its lines use ("Type 1", "Inside", "Straight penalty", in
    Deuces Wild "Gaps", "Straight patterns" and so on), each with its meaning and an example. The words come from the
    engine's `chartTerms`, as in the app. The tie-break rule speaks of penalty cards on every chart, so when no line
    has a penalty term the key ends with "Penalty cards". Suits print as letters, and a note beside the key's title says
    so. The key stays whole: where the chart leaves no room for it, it goes on the next page (four of the 48 library
    layouts, all Deuces Wild, are a page longer for it).
  - "Your heuristics": each card's rule, exceptions, mnemonic and the engine's figures. Under AI wording, the engine's
    own rule is printed too, as on the card in the app.
  - Every page's foot: the date, page number, and "Check a casino's house rules before using a strategy card at the
    table."
- **Wallet card**: the same chart on business-card panels (3.5 × 2 in), two across, with a solid cut line and dashed
  fold lines. It uses the largest type that fits:
  - two panels (one card folded in half), down to 6 pt;
  - else four, down to 5.5 pt;
  - else six, down to 5 pt.

  Every library table's Beginner, Intermediate and Expert chart fits, on letter and A4. A chart that didn't would
  print as much as fits and point to the full pages. It has no key to the terms: even one sentence a term would shrink
  the type or add panels on every library chart.

## How it's built

- `apps/web/src/print/strategy-pdf.ts`:
  - `layout()` works out every drawing step (text and lines, page by page) from the content and the fonts' metrics.
  - `buildStrategyPdf()` draws the steps with pdf-lib and sets the document's title, author and dates.
  - `printable()` keeps text the standard fonts can print: common symbols are spelled out (≥, suits) and anything else
    becomes "?". Line breaks stay.
  - `wrap()` breaks text by words, and breaks a word longer than a line.
- `apps/web/src/services/print.ts`:
  - `printService.strategy(machineId, tier)` gathers the pay table's name, the chart (the engine's `ladderChart`, now
    with Deuces sections and the tie-break rule) and the machine's non-archived cards.
  - It returns `printContent()` and a file name such as `perfect-draw-9-6-jacks-or-better-expert.pdf`.
- `apps/web/src/heuristics/PrintPanel.tsx`: "Take your strategy with you" on the Heuristics page. It offers your
  strategy chart (the same choice as on Train and in the analyzer, Beginner to start), a paper choice
  and **Download PDF**, then says what was saved.
- Tests:
  - `tests/print-pdf.test.ts`, on the real precomputed charts of all eight library tables at every tier, on both paper
    sizes. It checks that every chart line is printed, numbered, on the full pages and on the wallet card; that all text
    stays inside its page and its wallet panel; that the key explains every term the lines use, plus the tie-break's penalty cards, whole on one page, and leaves the wallet card's type and panels as they were; and that the PDF opens with the right page count, size and title. Set
    `PRINT_SAMPLES=<dir>` to keep sample files.
  - The same file plays hands from the printed content alone (lines from the top, "else" in order, then the tie-break)
    and checks each against the engine's `strategyChoice`. It covers one deal in every 3 for 9/6 Jacks or Better and one
    in every 7 for Double Double Bonus and NSUD, at every tier. It also checks Replit's case: Jc Qs Ah 3d 5c on the
    Beginner chart holds QJ, not AQ. Another test checks that a 100-character custom name wraps inside the page on
    both paper sizes.
  - `e2e/heuristics.spec.ts` "print": saves a Rule Lab card, downloads a Beginner A4 PDF and opens it.

## Later

A layout with the pay table's own pay lines, a choice of which cards to print, and type larger than 5 pt for the
longest Deuces Wild charts (for example, a wallet card of the top lines only).
