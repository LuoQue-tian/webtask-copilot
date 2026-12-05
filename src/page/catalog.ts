import { chapterHeadings } from "./current-group";

export type Catalog = {
  title: string;
  original: string;
  leaves: string[];
  collapsed: string[];
};
const unit = /^Unit\s*\d+\b/i;
const task = /^Task\s*\d+$/i;
const selected =
  "[aria-current]:not([aria-current=false]),[aria-selected=true],[data-selected=true],.active,.current,.selected,.is-current,.is-active,.Mui-selected,.ant-menu-item-selected,.ant-menu-submenu-selected";

function rows(root: Element) {
  const doc = root.ownerDocument;
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const result: { label: string; el: HTMLElement; depth: number }[] = [];
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    const label = node.data.trim().replace(/\s+/g, " ");
    const el = node.parentElement;
    if (
      !el ||
      !/^[A-Za-z]/.test(label) ||
      label.length > 140 ||
      el.closest("script,style,[hidden],[aria-hidden=true]")
    )
      continue;
    const range = doc.createRange();
    range.selectNodeContents(node);
    const rect = range.getBoundingClientRect();
    if (!rect.width || !rect.height) continue;
    let level = 0;
    for (let p: Element | null = el; p && p !== root; p = p.parentElement)
      if (p.matches("li,[role=treeitem],[role=menuitem]")) level++;
    result.push({
      label,
      el,
      depth: level * 10000 + Math.round(rect.left / 4),
    });
  }
  return result;
}

function directoryRoot(doc: Document) {
  const menus = Array.from(doc.querySelectorAll<HTMLElement>('[role=menu]')).filter(el =>
    !el.parentElement?.closest('[role=menu]') &&
    Array.from(el.querySelectorAll('[role=menuitem] button,[role=menuitem] [role=button]')).some(b => unit.test(b.textContent?.trim() || "")));
  if (menus.length) return menus.find(el => el.getBoundingClientRect().width > 0) || menus[0];
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    if (!unit.test(walker.currentNode.textContent?.trim() || "")) continue;
    for (
      let p = walker.currentNode.parentElement;
      p && p !== doc.body;
      p = p.parentElement
    ) {
      if (!p.getClientRects().length) continue;
      const semantic = p.matches("aside,nav,[role=navigation],[role=tree],[role=menu]");
      if (
        !semantic &&
        p.getBoundingClientRect().width > doc.documentElement.clientWidth * 0.55
      )
        continue;
      const text = p.innerText;
      if (
        /Task\s*\d+/i.test(text) &&
        ((text.match(/Unit\s*\d+/gi) || []).length >= 2 || (semantic && !p.parentElement?.closest("[role=menu],[role=menuitem],[role=treeitem]")))
      )
        return p;
    }
  }
}

function inspect(doc: Document, wanted?: string) {
  const root = directoryRoot(doc);
  if (!root) return;
  // The textbook exposes a nested menu even when some branches are folded.
  const buttons = Array.from(root.querySelectorAll<HTMLElement>('[role=menuitem] button,[role=menuitem] [role=button]'));
  const semanticRows = buttons.flatMap(el => {
    const item = el.closest('[role=menuitem]')!;
    if (item.querySelector('button,[role=button]') !== el) return [];
    const label = (el.getAttribute('aria-label') || el.textContent || '').trim().replace(/\s+/g, ' ');
    let depth = 0;
    for (let p = item.parentElement; p && p !== root; p = p.parentElement)
      if (p.matches('[role=menuitem]')) depth++;
    return label ? [{el, label, depth}] : [];
  });
  const entries = semanticRows.some(row => unit.test(row.label)) ? semanticRows : rows(root);
  const units = entries.filter((r) => unit.test(r.label));
  const choices = units
    .map((r, i) => ({
      title: r.label,
      rows: entries.slice(
        entries.indexOf(r) + 1,
        units[i + 1] ? entries.indexOf(units[i + 1]) : undefined,
      ),
    }))
    .filter((u) => u.rows.length > 0);
  const active = choices.filter((u) =>
    u.rows.some((r) => r.el.closest(selected)),
  );
  const bodyUnits = new Set(chapterHeadings(doc, true).filter(h => !root.contains(h.node) && unit.test(h.direction)).map(h => h.direction));
  const named = choices.filter(u => bodyUnits.has(u.title));
  const current = wanted
    ? choices.find((u) => u.title === wanted || u.title.match(unit)?.[0].toLowerCase().replace(/\s/g,"") === wanted.toLowerCase().replace(/\s/g,""))
    : active.length === 1
      ? active[0]
      : named.length === 1 ? named[0] : choices.length === 1
        ? choices[0]
        : undefined;
  if (!current) return;
  const stack: typeof entries = [],
    leaves = new Map<string, HTMLElement>(),
    closed = new Map<string, HTMLElement>(),
    ambiguous = new Set<string>();
  let original = "";
  current.rows.forEach((r, i) => {
    while (stack.length && stack.at(-1)!.depth >= r.depth) stack.pop();
    stack.push(r);
    const path = stack.map((x) => x.label).join(" → ");
    const control =
      r.el.closest<HTMLElement>(
        "button,a,[role=treeitem],[aria-expanded],summary",
      ) || r.el;
    if (
      control.getAttribute("aria-expanded") === "false" &&
      !task.test(r.label)
    ) {
      closed.set(path, control);
      return;
    }
    if (current.rows[i + 1]?.depth > r.depth) return;
    if (leaves.has(path)) ambiguous.add(path);
    leaves.set(path, r.el);
    const mark = r.el.closest(selected);
    if (mark && mark.textContent?.trim() === r.el.textContent?.trim())
      original = path;
  });
  for (const path of ambiguous) leaves.delete(path);
  return { root, title: current.title, leaves, original, closed, ambiguous };
}

export async function catalogInfo(doc: Document, wanted?: string): Promise<Catalog | null> {
  let c = inspect(doc, wanted);
  if (!c) return null;
  const title = c.title,
    attempted = new Set<string>();
  while (c && attempted.size < 50) {
    const next = [...c.closed].find(([path]) => !attempted.has(path));
    if (!next) break;
    attempted.add(next[0]);
    next[1].click();
    await new Promise((resolve) => setTimeout(resolve, 250));
    c = inspect(doc, title);
  }
  return c
    ? {
        title,
        original: c.original,
        leaves: [...c.leaves.keys()],
        collapsed: [...c.closed.keys(), ...c.ambiguous],
      }
    : null;
}
export function openCatalogLeaf(doc: Document, title: string, path: string) {
  const c = inspect(doc, title),
    el = c?.leaves.get(path);
  if (!el || !el.isConnected || el.closest("form,[type=submit]"))
    throw new Error("目录条目已变化。");
  el.click();
}
export function catalogBody(doc: Document, branch?: string) {
  const root = directoryRoot(doc);
  const headings = chapterHeadings(doc, true).filter(
    (h) => !root?.contains(h.node),
  );
  const first = headings[0];
  if (!first) return "";
  if (branch) {
    const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
    let found = false;
    while (walker.nextNode()) {
      const node = walker.currentNode;
      if (
        !root?.contains(node) &&
        node.textContent?.trim() === branch &&
        node.parentElement?.getClientRects().length
      ) {
        found = true;
        break;
      }
    }
    if (!found) return "";
  }
  const range = doc.createRange();
  range.selectNodeContents(doc.body);
  range.setStartBefore(first.node);
  const text = range.toString().replace(/\s+/g, " ");
  let hash = 0;
  for (let i = 0; i < text.length; i++)
    hash = (hash * 31 + text.charCodeAt(i)) | 0;
  return String(hash);
}
export { directoryRoot };
