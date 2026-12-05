import { catalogInfo, openCatalogLeaf } from "./catalog";
import { readChapter } from "./chapter";
import type { UnitScan } from "./unit-scan";

const chapterPath = /^(\/learner\/textbook\/book\/[^/]+)\/chapter\/[^/]+\/?$/;
const unitLabel = /^(?:Unit\s*\d+\b|第\s*[\d一二三四五六七八九十]+\s*单元)/i;

// Use only a named reader and ordinary links explicitly grouped under one Unit.
function unitDirectory(doc: Document, current: string) {
  const book = chapterPath.exec(current)?.[1];
  const frames = Array.from(
    doc.querySelectorAll<HTMLIFrameElement>("iframe[name]"),
  ).filter(
    (f) =>
      f.getClientRects().length &&
      f.name &&
      !f.name.startsWith("_") &&
      f.src.startsWith("https://ipub.unipus.cn/learner/textbook/book/"),
  );
  if (!book || frames.length !== 1) return;
  const frame = frames[0];
  const links = Array.from(
    doc.querySelectorAll<HTMLAnchorElement>("a[href][target]"),
  ).filter(
    (a) =>
      a.target === frame.name &&
      a.origin === "https://ipub.unipus.cn" &&
      chapterPath.exec(a.pathname)?.[1] === book &&
      !a.search &&
      !a.hash &&
      !a.hasAttribute("download") &&
      a.getClientRects().length,
  );
  const active = links.filter((a) => a.pathname === current);
  if (active.length !== 1) return;
  for (
    let parent = active[0].parentElement;
    parent;
    parent = parent.parentElement
  ) {
    if (!parent.matches("li,details,[role=treeitem]")) continue;
    const heading = Array.from(parent.children).find(
      (el) =>
        el.matches("summary,span,button,h1,h2,h3,h4,[role=heading]") &&
        unitLabel.test(el.textContent?.trim() || ""),
    );
    if (!heading) continue;
    if (
      Array.from(parent.querySelectorAll("li,details,[role=treeitem]")).some(
        (node) =>
          Array.from(node.children).some(
            (el) =>
              el.matches("summary,span,button,h1,h2,h3,h4,[role=heading]") &&
              unitLabel.test(el.textContent?.trim() || ""),
          ),
      )
    )
      return;
    const children = links.filter((a) => parent.contains(a));
    if (
      children.length < 2 ||
      new Set(children.map((a) => a.pathname)).size !== children.length
    )
      return;
    return {
      title: heading.textContent!.trim(),
      frame,
      children,
      original: active[0],
    };
  }
}

async function visit(frame: HTMLIFrameElement, link: HTMLAnchorElement) {
  if (!frame.isConnected || !link.isConnected)
    throw new Error("教材目录已切换。");
  await new Promise<void>((resolve, reject) => {
    const loaded = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      frame.removeEventListener("load", loaded);
      reject(new Error("目录链接未加载指定章节。"));
    }, 8000);
    frame.addEventListener("load", loaded, { once: true });
    link.click();
  });
}

export async function collectReaderUnit(
  doc: Document,
  progress: (text: string, done?: number, total?: number) => void,
  processChapter: (result: UnitScan, path: string) => Promise<void>,
): Promise<UnitScan> {
  const current = await readChapter(doc, "path");
  const directory = unitDirectory(doc, current);
  async function read(path: string) {
    const result = await readChapter(doc, "unit", path);
    await processChapter(result, path);
    return result;
  }
  if (!directory) {
    const routeUnit = /\/courseware\/u(\d+)(?:\/|$)/i.exec(doc.location.hash)?.[1];
    const hint = routeUnit ? "Unit " + routeUnit : undefined;
    const outer = await catalogInfo(doc, hint);
    const catalog = outer || (await readChapter(doc, "catalog", hint));
    if (!catalog?.leaves.length) {
      const result = await read(current);
      const message = "未定位当前单元目录，仅提取当前章节已加载正文。请展开当前 Unit 的目录并选中其中一项后重试。";
      result.markdown = result.markdown.replace(result.scope, message);
      result.scope = message;
      return result;
    }
    const open = async (leaf: string) =>
      outer
        ? openCatalogLeaf(doc, catalog.title, leaf)
        : await readChapter(doc, "openLeaf", catalog.title, leaf);
    const sections: string[] = [];
    let last = catalog.original,
      confirmed = 0,
      groupsRead = 0,
      candidates = 0,
      pending = 0;
    const parent = (s: string) => s.split(" → ").slice(0, -1).join(" → ");
    try {
      for (const [index, leaf] of catalog.leaves.entries()) {
        progress(catalog.title + " · " + leaf, index, catalog.leaves.length);
        try {
          const before = await readChapter(doc, "bodyKey");
          if (last !== leaf) await open(leaf);
          let stable = "",
            ready = false;
          for (let attempt = 0; attempt < 24; attempt++) {
            await new Promise((resolve) => setTimeout(resolve, 200));
            let body = "";
            try {
              body = await readChapter(doc, "bodyKey");
            } catch {
              continue;
            }
            if (body && body === stable) {
              const parts = leaf.split(" → ");
              const sameSection =
                last &&
                parent(last) === parent(leaf) &&
                /^Task /i.test(parts.at(-1)!);
              const branch = parts.at(-2);
              if (
                body !== before ||
                last === leaf ||
                sameSection ||
                (branch && (await readChapter(doc, "bodyKey", branch)) === body) ||
                (!/^Task/i.test(parts.at(-1)!) &&
                  (await readChapter(doc, "bodyKey", parts.at(-1))) === body)
              ) {
                ready = true;
                break;
              }
            }
            stable = body;
          }
          if (!ready) throw new Error("未确认小节正文切换。");
          const path = await readChapter(doc, "path");
          if (path.split("/chapter/")[0] !== current.split("/chapter/")[0])
            throw new Error("教材已切换。");
          let result: UnitScan | undefined;
          for (let attempt = 0; ; attempt++) {
            try {
              result = await readChapter(doc, "unit", path, leaf);
              if (result.groupsRead || !result.pending || attempt >= 2) break;
            } catch (error) {
              if (attempt >= 2 || !/未发现|未唯一定位|正文已更新|尚未/.test(String(error))) throw error;
            }
            await new Promise(resolve => setTimeout(resolve, 450 * (attempt + 1)));
          }
          await processChapter(result, path);
          confirmed++;
          groupsRead += result.groupsRead;
          candidates += result.candidates;
          pending += result.pending;
          sections.push(
            "## " + leaf,
            "",
            result.markdown.replace(/^# .*\n/, "").replace(/^## /gm, "### "),
          );
          last = leaf;
        } catch (error) {
          sections.push(
            "## " + leaf,
            "",
            "> 待核对：" +
              (error instanceof Error ? error.message : "读取失败"),
          );
          last = "";
        } finally {
          progress(leaf, index + 1, catalog.leaves.length);
        }
      }
    } finally {
      if (catalog.original && last !== catalog.original)
        try {
          await open(catalog.original);
        } catch {
          sections.push("阅读位置需手动恢复。");
        }
    }
    const scope =
      "当前单元目录已读取 " +
      confirmed +
      "/" +
      catalog.leaves.length +
      " 个可见末级条目。" +
      (catalog.collapsed.length
        ? "仍有折叠分支：" + catalog.collapsed.join("、")
        : "请核对目录是否已展开。");
    return {
      title: catalog.title,
      scope,
      groupsRead,
      candidates,
      pending,
      markdown: [
        "# " + catalog.title + " · 练习题",
        "",
        scope,
        "",
        ...sections,
      ].join("\n"),
    };
  }
  const { frame, children, original, title } = directory;
  const sections: string[] = [];
  let lastPath = current,
    groupsRead = 0,
    pending = 0,
    candidates = 0,
    scanned = 0;
  for (const [i, link] of children.entries()) {
    const name = link.textContent?.trim() || "章节 " + (i + 1);
    progress("正在读取 " + (i + 1) + "/" + children.length + " · " + name, i, children.length);
    try {
      if ((await readChapter(doc, "path")) !== lastPath)
        throw new Error("阅读位置已改变。");
      if (link.pathname !== lastPath) {
        await visit(frame, link);
        lastPath = link.pathname;
      }
      const result = await read(lastPath);
      scanned++;
      progress(name, i + 1, children.length);
      groupsRead += result.groupsRead;
      pending += result.pending;
      candidates += result.candidates;
      sections.push(
        "## " + name,
        "",
        result.markdown.replace(/^# .*\n/, "").replace(/^## /gm, "### "),
      );
    } catch (error) {
      sections.push(
        "## " + name,
        "",
        "> 待补：" + (error instanceof Error ? error.message : "读取失败。"),
      );
      for (const rest of children.slice(i + 1))
        sections.push(
          "## " + rest.textContent?.trim(),
          "",
          "> 待补：尚未访问。",
        );
      break;
    }
  }
  let scope =
    "目录内已读取 " +
    scanned +
    "/" +
    children.length +
    " 个章节，请核对分页与目录。";
  if (lastPath !== current) {
    try {
      if ((await readChapter(doc, "path")) === lastPath)
        await visit(frame, original);
    } catch {
      scope += " 阅读位置请手动恢复。";
    }
  }
  return {
    title,
    scope,
    groupsRead,
    candidates,
    pending,
    markdown: ["# " + title + " · 练习题", "", scope, "", ...sections].join(
      "\n",
    ),
  };
}
