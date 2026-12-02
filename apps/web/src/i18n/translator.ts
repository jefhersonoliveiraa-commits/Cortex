/**
 * Córtex: Brazilian Portuguese for the whole interface.
 *
 * The editor has thousands of English strings spread over ~950 files. Instead of rewriting
 * each component, this layer translates what is on screen: text nodes and the readable
 * attributes (aria-label, title, placeholder, alt) are looked up in `pt-br.txt` as they appear
 * and whenever React updates them. React keeps working on the same nodes, so nothing breaks
 * when a string has no translation yet: it simply stays in English.
 *
 * Also replaces the old brand name ("OpenReel", "Open Reel Video") with "Córtex" everywhere.
 */
import dictionaryText from "./pt-br.txt?raw";

export interface Dictionary {
  exact: Map<string, string>;
  patterns: Array<{ re: RegExp; out: string }>;
}

const SEPARATOR = " ⇒ ";
const BRAND = /Open ?Reel(?: Video)?/g;

const ENGLISH_GLUE = /\b(?:to|the|this|that|your|before|after|into|from|with|when|for|and|is|are)\b/i;
/** A placeholder that is one bare English UI noun ("Add captions", "Rename project") would leave half the phrase in English. */
const ENGLISH_NOUN = /^(?:captions?|subtitles?|audio|transitions?|project|clips?|tracks?|music|video|text|effects?|position|layers?|markers?|keyframes?|media|title|titles|sequence|timeline|image|images|shapes?|stickers?)$/;

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function parseDictionary(text: string): Dictionary {
  const exact = new Map<string, string>();
  const patterns: Dictionary["patterns"] = [];
  for (const line of text.split("\n")) {
    if (!line.trim() || line.startsWith("#")) continue;
    const at = line.indexOf(SEPARATOR);
    if (at < 0) continue;
    const en = line.slice(0, at).replace(/\s+/g, " ").trim();
    const pt = line.slice(at + SEPARATOR.length).trim();
    if (!en || !pt) continue;
    if (/\{\d\}/.test(en)) {
      const source = escapeRegExp(en).replace(/\\\{(\d)\\\}/g, (_m, n: string) => `(?<g${n}>.*?)`);
      patterns.push({ re: new RegExp(`^${source}$`, "s"), out: pt });
    } else {
      exact.set(en, pt);
    }
  }
  // Longer, more specific templates first.
  patterns.sort((a, b) => b.re.source.length - a.re.source.length);
  return { exact, patterns };
}

/** Translated text, or null when there is nothing to change. */
export function translateText(value: string, dict: Dictionary): string | null {
  if (!/[A-Za-z]{2}/.test(value)) return null;
  const lead = value.match(/^\s*/)?.[0] ?? "";
  const trail = value.match(/\s*$/)?.[0] ?? "";
  const core = value.slice(lead.length, value.length - trail.length).replace(/\s+/g, " ");
  let out = dict.exact.get(core);
  if (out === undefined) {
    for (const { re, out: template } of dict.patterns) {
      const match = re.exec(core);
      if (!match?.groups) continue;
      const groups = match.groups;
      // A placeholder stands for a name or a number, never for the rest of an English
      // sentence ("Add {0}" must not turn "Add music to the timeline" into a half translation).
      if (Object.values(groups).some((part) => part.length > 48 || ENGLISH_GLUE.test(part) || (ENGLISH_NOUN.test(part) && !dict.exact.has(part)))) continue;
      out = template.replace(/\{(\d)\}/g, (_m, n: string) => {
        const part = groups[`g${n}`] ?? "";
        return dict.exact.get(part) ?? part;
      });
      break;
    }
  }
  if (out === undefined) {
    if (!BRAND.test(core)) return null;
    BRAND.lastIndex = 0;
    out = core;
  }
  BRAND.lastIndex = 0;
  out = out.replace(BRAND, "Córtex");
  const result = lead + out + trail;
  return result === value ? null : result;
}

const ATTRIBUTES = ["aria-label", "title", "placeholder", "alt", "aria-description", "aria-roledescription"] as const;
const SKIP = "script,style,textarea,code,pre,[contenteditable='true'],[translate='no'],[data-no-translate]";

// Córtex: the bulk of the dictionary (~7k strings) is its own chunk so the startup bundle stays small.
// main.tsx waits for it (with a short timeout) before the first render, so nothing flashes in English.
let extraText = "";
let dictionary: Dictionary | null = null;
export function getDictionary(): Dictionary {
  dictionary ??= parseDictionary(extraText ? `${dictionaryText}\n${extraText}` : dictionaryText);
  return dictionary;
}

let installedDoc: Document | null = null;
let fullLoad: Promise<void> | null = null;
/** Load the complementary dictionary once; whatever is already on screen is translated again. */
export function loadFullDictionary(): Promise<void> {
  fullLoad ??= import("./pt-br-extra.txt?raw")
    .then((module) => {
      extraText = module.default;
      dictionary = null;
      memo.clear();
      if (installedDoc?.body) translateTree(installedDoc.body);
    })
    .catch((error: unknown) => {
      fullLoad = null;
      console.warn("[cortex] dicionário complementar não carregou", error);
    });
  return fullLoad;
}

function skipped(element: Element | null): boolean {
  return !element || element.closest(SKIP) !== null;
}

// Córtex: the same strings come back thousands of times (re-renders, lists); each is looked up once.
const memo = new Map<string, string | null>();
function translateCached(value: string, dict: Dictionary): string | null {
  if (value.length > 400) return translateText(value, dict);
  let hit = memo.get(value);
  if (hit === undefined) {
    hit = translateText(value, dict);
    if (memo.size > 20000) memo.clear();
    memo.set(value, hit);
  }
  return hit;
}

function translateTextNode(node: Text, dict: Dictionary): void {
  const value = node.nodeValue;
  // Numbers, times and symbols ("0:12 / 0:45") never need a translation: skip the DOM walk too.
  if (!value || !/[A-Za-z]{2}/.test(value) || skipped(node.parentElement)) return;
  const next = translateCached(value, dict);
  if (next !== null) node.nodeValue = next;
}

function translateAttributes(element: Element, dict: Dictionary): void {
  for (const name of ATTRIBUTES) {
    const value = element.getAttribute(name);
    if (!value) continue;
    const next = translateCached(value, dict);
    if (next !== null) element.setAttribute(name, next);
  }
}

export function translateTree(root: Node, dict: Dictionary = getDictionary()): void {
  if (root.nodeType === Node.TEXT_NODE) {
    translateTextNode(root as Text, dict);
    return;
  }
  if (root.nodeType !== Node.ELEMENT_NODE && root.nodeType !== Node.DOCUMENT_NODE && root.nodeType !== Node.DOCUMENT_FRAGMENT_NODE) return;
  if (root.nodeType === Node.ELEMENT_NODE) {
    if (skipped(root as Element)) return;
    translateAttributes(root as Element, dict);
  }
  const doc = root.ownerDocument ?? (root as Document);
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.nodeType === Node.TEXT_NODE) translateTextNode(node as Text, dict);
    else translateAttributes(node as Element, dict);
  }
}

/** Translate the page now and keep translating whatever React renders next. */
export function installTranslator(doc: Document = document): () => void {
  installedDoc = doc;
  void loadFullDictionary();
  const dict = getDictionary();
  translateTree(doc.body, dict);
  const title = translateText(doc.title, dict);
  if (title !== null) doc.title = title;
  doc.documentElement.lang = "pt-BR";

  const observer = new MutationObserver((records) => {
    const dict = getDictionary();
    for (const record of records) {
      if (record.type === "characterData") translateTextNode(record.target as Text, dict);
      else if (record.type === "attributes") {
        const element = record.target as Element;
        if (!skipped(element)) translateAttributes(element, dict);
      } else {
        record.addedNodes.forEach((node) => translateTree(node, dict));
      }
    }
  });
  observer.observe(doc.body, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
    attributeFilter: [...ATTRIBUTES],
  });
  const head = doc.querySelector("title");
  const titleObserver = head
    ? new MutationObserver(() => {
        const next = translateText(doc.title, getDictionary());
        if (next !== null) doc.title = next;
      })
    : null;
  if (head) titleObserver?.observe(head, { childList: true, characterData: true, subtree: true });
  return () => {
    if (installedDoc === doc) installedDoc = null;
    observer.disconnect();
    titleObserver?.disconnect();
  };
}
