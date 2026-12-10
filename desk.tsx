import { useEffect, useRef, useSyncExternalStore } from "react";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import type { QuestionGroup } from "./server";
import type { Tr } from "./i18n-app";

let outlet: HTMLDivElement | null = null;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};
const getOutlet = () => outlet;

export function useDeskOutlet() {
  return useSyncExternalStore(subscribe, getOutlet);
}

export function JarvisPage() {
  const target = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = target.current;
    outlet = element;
    for (const listener of listeners) listener();
    return () => {
      if (outlet !== element) return;
      outlet = null;
      for (const listener of listeners) listener();
    };
  }, []);
  return <div ref={target} className="h-full min-h-0 w-full overflow-y-auto" />;
}

export function Desk({ tr, status, question, conversation, composer, target, notices, settings }: {
  tr: Tr; status: string; conversation: ReactNode; composer: ReactNode;
  question: ReactNode; target: ReactNode; notices: ReactNode; settings: ReactNode;
}) {
  return (
    <div aria-label={tr("deskLabel")} className="mx-auto min-h-full w-full max-w-[74rem] px-4 py-5 text-foreground sm:px-7 sm:py-8">
      <header className="mb-5 flex items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <div className="grid size-10 shrink-0 place-items-center rounded-xl border border-border bg-card">
            <Icon name="AudioLines" className="size-5" />
          </div>
          <h1 className="truncate text-lg font-semibold">Jarvis Voice</h1>
        </div>
        <span role="status" className="text-right text-xs text-muted-foreground">{status}</span>
      </header>
      <div className="grid min-w-0 items-start gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(17rem,21rem)]">
        <section className="min-w-0 overflow-hidden rounded-2xl border border-border bg-card">
          <div className="border-b border-border px-4 py-3 sm:px-6">{target}</div>
          <div className="space-y-4 px-4 py-4 sm:px-6">
            {question}
            {composer}
          </div>
          <div className="border-t border-border bg-background/45 px-4 py-4 sm:px-6">
            <h2 className="mb-3 text-xs font-medium text-muted-foreground">{tr("conversation")}</h2>
            {conversation}
          </div>
        </section>
        <aside className="min-w-0 space-y-4">
          <section className="rounded-2xl border border-border bg-card px-4 py-4 sm:px-5">
            <h2 className="mb-3 text-sm font-semibold">{tr("threadActivity")}</h2>
            {notices}
          </section>
          <details className="rounded-2xl border border-border bg-card px-4 py-3 sm:px-5">
            <summary className="cursor-pointer rounded text-sm font-semibold focus-visible:outline focus-visible:outline-ring">{tr("voiceAndKeys")}</summary>
            <div className="mt-4">{settings}</div>
          </details>
        </aside>
      </div>
    </div>
  );
}

export function QuestionCard({ tr, groups, draft, choose, play, fallback }: {
  tr: Tr; groups: QuestionGroup[]; draft: string; choose?: (number: number) => void; play?: () => void; fallback?: string;
}) {
  return (
    <section aria-label={tr("activeQuestion")} className="space-y-3 rounded-xl border border-amber-500/30 bg-amber-500/5 p-3.5">
      <div className="flex items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-xs font-semibold">
          <Icon name="MessageSquare" className="size-4 text-amber-600 dark:text-amber-400" />
          {tr("agentWaiting")}
        </h2>
        {play && <Button variant="ghost" size="sm" onClick={play} aria-label={tr("listenToQuestion")}>
          <Icon name="Volume2" className="size-4" /> {tr("repeat")}
        </Button>}
      </div>
      {groups.length ? groups.map((group, index) => (
        <div key={index} className="min-w-0 space-y-2">
          <p className="break-words text-sm font-medium leading-relaxed">
            {groups.length > 1 ? `${index + 1}. ` : ""}{group.prompt}
          </p>
          {!!group.options.length && <ol className="space-y-1.5">
            {group.options.map((option, index) => {
              const selected = draft === tr("optionCommand", { number: index + 1 });
              const label = <><span className="mt-0.5 min-w-5 text-xs tabular-nums text-muted-foreground">{index + 1}.</span>
                <span className="min-w-0 break-words">
                  <span className="block text-sm font-medium">{option.label}</span>
                  {option.description && <span className="mt-0.5 block text-xs leading-relaxed text-muted-foreground">{option.description}</span>}
                </span></>;
              return <li key={index}>{choose && groups.length === 1 && !group.multiSelect
                ? <button type="button" aria-pressed={selected}
                  className="flex w-full items-start rounded-lg border border-border bg-card px-2.5 py-2 text-left outline-none hover:bg-muted focus-visible:ring-1 focus-visible:ring-ring aria-pressed:border-foreground aria-pressed:bg-muted"
                  onClick={() => choose(index + 1)}>{label}</button>
                : <div className="flex items-start px-2.5 py-1.5">{label}</div>}</li>;
            })}
          </ol>}
          {group.allowFreeText && !!group.options.length && <p className="text-xs text-muted-foreground">{tr("freeTextAllowed")}</p>}
          {group.multiSelect && <p className="text-xs text-muted-foreground">{tr("multiSelectAllowed")}</p>}
        </div>
      )) : <p className="whitespace-pre-line break-words text-sm leading-relaxed">{fallback || tr("openThreadForQuestion")}</p>}
    </section>
  );
}

export function Conversation({ tr, entries, running, play }: {
  tr: Tr; entries: { id: number; prompt: string; reply: string; question: boolean }[]; running: string;
  play: (text: string, attemptId?: string, question?: boolean) => void;
}) {
  if (!entries.length && !running) return (
    <p className="text-sm text-muted-foreground">{tr("conversationEmpty")}</p>
  );
  return (
    <ol className="space-y-4" aria-label={tr("recentCommands")}>
      {entries.map((entry) => (
        <li key={entry.id} className="space-y-2">
          {entry.prompt && <p className="ml-auto w-fit max-w-[90%] break-words rounded-xl border border-border bg-muted px-3 py-2 text-sm">{entry.prompt}</p>}
          <div className="flex items-start gap-1">
            <p className="min-w-0 flex-1 whitespace-pre-line break-words px-1 py-1 text-sm leading-relaxed">{entry.reply}</p>
            <Button variant="ghost" size="icon" aria-label={tr("listenToReply")} onClick={() => play(entry.reply, undefined, entry.question)}>
              <Icon name="Volume2" className="size-4" />
            </Button>
          </div>
        </li>
      ))}
      {running && <li className="break-words text-sm text-muted-foreground">{running}</li>}
    </ol>
  );
}
