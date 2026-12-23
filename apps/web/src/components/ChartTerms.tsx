import { useMemo } from "react";
import { explainTerms } from "../table/hold-names";
import { Disclosure } from "./ui";

/** Runs of ranks and cards ("2-3-4", "8♥ 9♥ J♥") stay on one line. */
const RUNS = /((?:(?:10|[2-9JQKA])-)+(?:10|[2-9JQKA])|(?:(?:10|[2-9JQKA])[♠♥♦♣] )+(?:10|[2-9JQKA])[♠♥♦♣])/;
const unbroken = (text: string) => text.split(RUNS).map((part, index) => index % 2 ? <b key={index}>{part}</b> : part);

/**
 * "What the terms mean", closed until asked for: the words these chart labels' names use ("type 1", "straight penalty"),
 * explained by the engine. Nothing when they use none of them.
 */
export function ChartTerms({ labels, familyId }: { labels: readonly string[]; familyId: string }) {
  const key = labels.join("\n");
  const terms = useMemo(() => explainTerms(key.split("\n"), familyId), [key, familyId]);
  return terms.length > 0 && <Disclosure className="chart-terms" summary="What the terms mean">
    <dl>{terms.map(({ id, term, meaning, example }) => <div key={id}>
      <dt>{term}</dt><dd>{unbroken(meaning)} <span>Example: {unbroken(example)}</span></dd>
    </div>)}</dl>
  </Disclosure>;
}
