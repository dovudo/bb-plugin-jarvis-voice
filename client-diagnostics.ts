import { useCallback, useEffect, useRef } from "react";
import type { PluginRpcClient } from "@get-bb/plugin-sdk/app";
import { clientDiagnostic, type Trace } from "./diagnostics";
import type { rpcContract } from "./server";
import type { z } from "zod";

const storageKey = "jarvis-voice:diagnostics";
const pendingLimit = 200;
const batchSize = 20;
const queueSchema = clientDiagnostic.array().max(pendingLimit);
type Event = z.infer<typeof clientDiagnostic>;

function restore(): Event[] {
  try {
    const result = queueSchema.safeParse(JSON.parse(sessionStorage.getItem(storageKey) ?? "[]"));
    if (result.success) return result.data;
  } catch { /* storage may be blocked */ }
  return [];
}

function save(events: Event[]) {
  try {
    if (events.length) sessionStorage.setItem(storageKey, JSON.stringify(events));
    else sessionStorage.removeItem(storageKey);
  } catch { /* the in-memory queue can still be sent */ }
}

export function useDiagnostics(rpc: PluginRpcClient<typeof rpcContract>, clientId: string, connected: boolean): Trace {
  const queue = useRef<Event[] | null>(null);
  queue.current ??= restore();
  const wake = useRef<() => void>(() => undefined);
  const inFlight = useRef(false);

  useEffect(() => {
    if (!connected) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    function schedule(delay = 120) {
      if (active && !timer && !inFlight.current && queue.current?.length) timer = setTimeout(flush, delay);
    }
    async function flush() {
      timer = undefined;
      const batch = queue.current?.slice(0, batchSize);
      if (!batch?.length) return;
      inFlight.current = true;
      let delay = 120;
      try {
        await rpc.call("diagnostics", { clientId, events: batch });
        const sent = new Set(batch.map(({ id }) => id));
        queue.current = queue.current?.filter(({ id }) => !sent.has(id)) ?? [];
        save(queue.current);
      } catch {
        delay = 3000;
      } finally {
        inFlight.current = false;
        if (active) schedule(delay);
        else wake.current();
      }
    }
    wake.current = schedule;
    schedule();
    return () => {
      active = false;
      wake.current = () => undefined;
      clearTimeout(timer);
    };
  }, [rpc, clientId, connected]);

  return useCallback<Trace>((phase, details) => {
    const event = { ...details, phase, at: Date.now(), id: crypto.randomUUID() };
    const events = queue.current ?? [];
    events.push(event);
    queue.current = events.length > pendingLimit ? events.slice(-pendingLimit) : events;
    save(queue.current);
    wake.current();
  }, []);
}
