import { useEffect, useState } from "react";
import { liveQuery } from "dexie";
import { trainingService } from "../services/training";
import type { Card } from "./core";
import type { TrainingTable } from "../services/training";
import type { ChartLineExample } from "@perfect-draw/engine";
import type { LadderChart, LadderTier } from "../worker/engine-api";
import { errorMessage } from "../hooks/useActionRunner";

/** Review cards and today's review on a table (with the review's length), kept current as you play. */
export function useReview(table: TrainingTable | null) {
  const [value, setValue] = useState<{ cards: Card[]; queue: Awaited<ReturnType<typeof trainingService.queue>>; version: string } | null>(null);
  // Cards come due as time passes without any write: ask again every minute.
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => setTick(value => value + 1), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  useEffect(() => {
    if (!table) { setValue(null); return; }
    const subscription = liveQuery(async () => {
      const [cards, queue] = await Promise.all([trainingService.cards(), trainingService.queue(table)]);
      return { cards: cards.filter(card => card.familyId === table.familyId), queue, version: await trainingService.version(table.familyId, queue.hidden) };
    }).subscribe({ next: setValue, error: () => setValue(null) });
    return () => subscription.unsubscribe();
  }, [table, tick]);
  return value;
}

/**
 * A table at a bet for review: its game and the categories it can deal (read from the engine, so outside liveQuery,
 * which only follows database reads).
 */
export function useTrainingTable(paytableId: string | undefined, coins: number | undefined) {
  const [value, setValue] = useState<{ key: string; table?: TrainingTable; error?: string } | null>(null);
  const key = paytableId && coins ? `${paytableId}:${coins}` : "";
  useEffect(() => {
    if (!paytableId || !coins) { setValue(null); return; }
    let cancelled = false;
    setValue({ key });
    trainingService.table(paytableId, coins).then(table => { if (!cancelled) setValue({ key, table }); },
      reason => { if (!cancelled) setValue({ key, error: errorMessage(reason) }); });
    return () => { cancelled = true; };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps -- the key names both inputs
  return value?.key === key ? value : null;
}

/** The game family of a pay table. */
export function useFamily(paytableId: string | undefined) {
  const [familyId, setFamilyId] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    if (!paytableId) { setFamilyId(null); return; }
    void trainingService.familyOf(paytableId).then(value => { if (!cancelled) setFamilyId(value); }, () => { if (!cancelled) setFamilyId(null); });
    return () => { cancelled = true; };
  }, [paytableId]);
  return familyId;
}

/** A table's chart for the Strategy Ladder (an engine call: a few seconds the first time for a table, longer for one you entered yourself). */
export function useLadderChart(paytableId: string | undefined, tier: LadderTier) {
  const [value, setValue] = useState<{ key: string; chart?: LadderChart; error?: string } | null>(null);
  const key = paytableId ? `${paytableId}:${tier}` : "";
  useEffect(() => {
    if (!paytableId) { setValue(null); return; }
    let cancelled = false;
    setValue({ key });
    trainingService.ladderChart(paytableId, tier).then(chart => { if (!cancelled) setValue({ key, chart }); },
      reason => { if (!cancelled) setValue({ key, error: errorMessage(reason) }); });
    return () => { cancelled = true; };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps -- the key names both inputs
  return value?.key === key ? value : null;
}

/** What a chart line's lesson shows, from the engine: the chart and the line's example. `retry` asks again after an error. */
export function useLessonContent(paytableId: string, tier: LadderTier, line: number) {
  const [value, setValue] = useState<{ key: string; chart?: LadderChart; example?: ChartLineExample | null; error?: string } | null>(null);
  const [tries, setTries] = useState(0);
  const key = `${paytableId}:${tier}:${line}:${tries}`;
  useEffect(() => {
    let cancelled = false;
    Promise.all([trainingService.ladderChart(paytableId, tier), trainingService.ladderExample(paytableId, tier, line)])
      .then(([chart, example]) => { if (!cancelled) setValue({ key, chart, example }); },
        reason => { if (!cancelled) setValue({ key, error: errorMessage(reason) }); });
    return () => { cancelled = true; };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps -- the key names every input
  return { ...(value?.key === key ? value : null), retry: () => setTries(count => count + 1) };
}

/** Strategy Ladder progress on a chart, kept current as you play (undefined while loading, null before the first ladder). */
export function useLadderProgress(paytableId: string | undefined, tier: LadderTier) {
  const [value, setValue] = useState<{ key: string; progress: Awaited<ReturnType<typeof trainingService.ladderProgress>> } | undefined>();
  const key = paytableId ? `${paytableId}:${tier}` : "";
  useEffect(() => {
    if (!paytableId) return;
    const subscription = liveQuery(() => trainingService.ladderProgress(paytableId, tier))
      .subscribe({ next: progress => setValue({ key, progress }), error: () => setValue({ key, progress: null }) });
    return () => subscription.unsubscribe();
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps -- the key names both inputs
  return value?.key === key ? value.progress : undefined;
}
