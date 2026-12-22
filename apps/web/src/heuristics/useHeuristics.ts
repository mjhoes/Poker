import { useEffect, useState } from "react";
import { liveQuery } from "dexie";
import type { AiProvider } from "@perfect-draw/shared";
import { useAiStore } from "../ai/store";
import type { MnemonicStyle } from "../ai/heuristics-ai";
import { heuristicService } from "../services/heuristics";
import { trainingService } from "../services/training";
import type { HeuristicCard, HeuristicMastery } from "../services/heuristics";

/**
 * The live heuristic cards for a machine's table and bet, and which ones' best-hold category you've mastered in Train (or
 * can't see yet), kept current. Mastery reads your history in the engine, so it follows the cards, and is read again only
 * when an answer lands, a quiet session closes or cards are added, not when one is reworded or archived.
 */
export function useHeuristicCards(machine: { paytableId: string; coins: number } | undefined) {
  const [value, setValue] = useState<{ paytableId?: string; cards: HeuristicCard[]; version: string } | null>(null);
  const [mastery, setMastery] = useState<{ key: string; of: ReadonlyMap<string, HeuristicMastery> } | null>(null);
  const paytableId = machine?.paytableId;
  useEffect(() => {
    const subscription = liveQuery(async () => ({
      paytableId, cards: await heuristicService.cards(), version: paytableId ? await trainingService.version(await trainingService.familyOf(paytableId)) : "",
    })).subscribe({ next: setValue, error: () => setValue({ paytableId, cards: [], version: "" }) });
    return () => subscription.unsubscribe();
  }, [paytableId]);
  const cards = (value?.cards ?? []).filter(card => card.paytableId === paytableId && card.coins === machine?.coins);
  const key = JSON.stringify([value?.version, ...cards.map(card => [card.id, card.targetLabelPair[0]]).sort()]);
  const ready = cards.length > 0 && value?.paytableId === paytableId;
  useEffect(() => {
    if (!ready) return;
    let cancelled = false;
    // If history can't be read, nothing is called mastered.
    heuristicService.mastery(cards).then(of => { if (!cancelled) setMastery({ key, of }); }, () => { if (!cancelled) setMastery({ key, of: new Map() }); });
    return () => { cancelled = true; };
  }, [key, ready]); // eslint-disable-line react-hooks/exhaustive-deps -- the key names the cards and what their mastery depends on
  return value && { cards, mastery: mastery?.key === key ? mastery.of : new Map<string, HeuristicMastery>() };
}

/** The provider and model size AI heuristics use: the chosen heuristics provider when its key is set, else the other. */
export function useHeuristicsAi() {
  const settings = useAiStore(state => state.settings);
  const keys = useAiStore(state => state.keys);
  const available = (["anthropic", "openai"] as AiProvider[]).filter(provider => !!keys[provider]);
  const preferred = settings?.heuristicsProvider ?? "anthropic";
  return {
    provider: available.includes(preferred) ? preferred : available[0] ?? null,
    tier: settings?.coachTier ?? "heavy",
    style: (settings?.mnemonicStyle ?? "phrase") as MnemonicStyle,
  };
}

/** The hold categories a rule can name on a table at a bet, with their names (an engine call). */
export function useCategories(paytableId: string | undefined, coins: number | undefined) {
  const [value, setValue] = useState<{ key: string; codes?: string[]; error?: string } | null>(null);
  const key = paytableId && coins ? `${paytableId}:${coins}` : "";
  useEffect(() => {
    if (!paytableId || !coins) { setValue(null); return; }
    let cancelled = false;
    setValue({ key });
    heuristicService.categories(paytableId, coins).then(codes => { if (!cancelled) setValue({ key, codes }); },
      reason => { if (!cancelled) setValue({ key, error: reason instanceof Error ? reason.message : String(reason) }); });
    return () => { cancelled = true; };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps -- the key names both inputs
  return value?.key === key ? value : null;
}
