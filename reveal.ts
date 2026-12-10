// "Show me where it talks about …": bb opens the thread at the right message and highlights the message. A long
// agent report is one message, so the place the user asked for can still be screens away. This finds the words in
// the rendered thread, scrolls the rest of the way and marks the text for a few seconds.
//
// It reads bb's page, which is not part of the plugin contract: rows of a thread carry data-timeline-row-id that
// starts with the thread id. When bb changes that, nothing is found and the view stays where bb put it. The page is
// not modified: the mark is a CSS custom highlight over a text range.

const MARK = "jarvis-found";
const MARK_MS = 6000;
const LOOK_MS = 9000;
const STEP_MS = 350;

// Search snippets carry markdown; the page shows it rendered.
export function plainPhrase(text: string) {
  return text.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[*_`#>|]/g, "").replace(/…/g, " ").replace(/\s+/g, " ").trim().toLowerCase();
}

type Spot = { node: Text; offset: number };

// The text of the rows as one lowercase string with single spaces, and where each of its characters lives.
function index(rows: Element[]) {
  let text = "";
  const spots: Spot[] = [];
  for (const row of rows) {
    const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
    let block: Element | null = null;
    for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
      // Text of two paragraphs must not run together into one word.
      const parent = node.parentElement?.closest("p, li, td, th, pre, h1, h2, h3, h4, h5, h6, blockquote, div") ?? null;
      if (parent !== block && text && !text.endsWith(" ")) { text += " "; spots.push({ node, offset: 0 }); }
      block = parent;
      for (let offset = 0; offset < node.data.length; offset++) {
        const char = node.data[offset]!;
        if (/\s/.test(char)) {
          if (text.endsWith(" ")) continue;
          text += " ";
        } else text += char.toLowerCase();
        spots.push({ node, offset });
      }
    }
  }
  return { text, spots };
}

function rangeOf(spots: Spot[], start: number, length: number) {
  const first = spots[start];
  const last = spots[start + length - 1];
  if (!first || !last) return null;
  const range = document.createRange();
  range.setStart(first.node, first.offset);
  range.setEnd(last.node, Math.min(last.node.data.length, last.offset + 1));
  return range;
}

function scrollerOf(element: Element | null) {
  for (let node = element; node; node = node.parentElement) {
    if (node.scrollHeight > node.clientHeight + 40 && /auto|scroll/.test(getComputedStyle(node).overflowY)) return node;
  }
  return null;
}

let styled = false;
function mark(range: Range) {
  if (typeof CSS === "undefined" || !("highlights" in CSS) || typeof Highlight === "undefined") return () => undefined;
  if (!styled) {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(`::highlight(${MARK}) { background-color: rgb(245 158 11 / 0.4); color: inherit; }`);
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
    styled = true;
  }
  const highlight = new Highlight(range);
  // The registry is map-like; the DOM types this plugin builds with do not say so.
  const registry = CSS.highlights as unknown as Map<string, Highlight>;
  registry.set(MARK, highlight);
  return () => { if (registry.get(MARK) === highlight) registry.delete(MARK); };
}

// Looks for the first of `phrases` (most specific first) that the thread shows, brings it into view and marks it.
// Returns a function that cancels the search and removes the mark.
export function revealText(threadId: string, phrases: string[]) {
  const wanted = [...new Set(phrases.map(plainPhrase).filter((phrase) => phrase.length >= 3))];
  let unmark = () => undefined as void;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const began = Date.now();
  let lastTop: number | null = null;
  function look() {
    timer = undefined;
    const rows = Array.from(document.querySelectorAll(`[data-timeline-row-id^="${CSS.escape(threadId)}:"]`));
    const scroller = scrollerOf(rows[0] ?? null);
    // bb is still loading history or scrolling to the message: wait until the view rests.
    const resting = scroller !== null && lastTop === scroller.scrollTop;
    lastTop = scroller?.scrollTop ?? null;
    if (scroller && resting) {
      const { text, spots } = index(rows);
      const top = scroller.getBoundingClientRect().top;
      for (const phrase of wanted) {
        const ranges: Range[] = [];
        for (let at = text.indexOf(phrase); at >= 0 && ranges.length < 40; at = text.indexOf(phrase, at + 1)) {
          const range = rangeOf(spots, at, phrase.length);
          if (range) ranges.push(range);
        }
        // bb has put the message at the top of the view: the place is the first match from there down.
        const range = ranges.find((item) => item.getBoundingClientRect().bottom >= top) ?? ranges[0];
        if (!range) continue;
        const box = range.getBoundingClientRect();
        const view = scroller.getBoundingClientRect();
        if (box.top < view.top + 60 || box.bottom > view.bottom - 140) {
          const calm = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
          scroller.scrollTo({ top: scroller.scrollTop + box.top - view.top - scroller.clientHeight * 0.3, behavior: calm ? "auto" : "smooth" });
        }
        unmark = mark(range);
        timer = setTimeout(unmark, MARK_MS);
        return;
      }
    }
    if (Date.now() - began < LOOK_MS) timer = setTimeout(look, STEP_MS);
  }
  if (wanted.length) timer = setTimeout(look, STEP_MS);
  return () => { if (timer) clearTimeout(timer); unmark(); };
}
