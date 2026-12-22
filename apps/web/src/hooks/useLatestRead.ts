import { useEffect, useRef } from "react";

/**
 * Runs `read` when `key` changes (null: not yet), then what it returns, which shows the result. Reading a long history
 * takes seconds, so one read runs at a time: changes meanwhile drop its result and bring one more read, for the latest.
 * `read` handles its own errors.
 */
export function useLatestRead(key: string | null, read: () => Promise<() => void>) {
  const queue = useRef<{ next: (() => Promise<void>) | null; busy: boolean }>({ next: null, busy: false }).current;
  useEffect(() => {
    if (key === null) return;
    let cancelled = false;
    const job = async () => { const show = await read(); if (!cancelled) show(); };
    queue.next = job;
    if (!queue.busy) void (async () => {
      queue.busy = true;
      while (queue.next) { const run = queue.next; queue.next = null; await run(); }
      queue.busy = false;
    })();
    return () => { cancelled = true; if (queue.next === job) queue.next = null; };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps -- the key names what `read` depends on
}
