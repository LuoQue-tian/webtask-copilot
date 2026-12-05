import { directoryRoot } from "./catalog";
import {
  chapterHeadings,

  exerciseText,
  groupSize,
  readGroupBetween,
  type Group,
  type Heading,
} from "./current-group";

import { newMediaList, type UnitMedia } from "./unit-media";

export interface UnitScan {
  title: string;
  scope: string;
  markdown: string;
  groupsRead: number;
  candidates: number;
  pending: number;
  media?: UnitMedia[];
}

function visiblePrompt(doc: Document, heading: Heading, end?: Text) {
  return exerciseText(doc, heading, end)
    .split(
      /^\s*(?:(?:正确|参考|我的|你的)?答案|答案解析|解析|准备时长|作答时长|点击开始|上一章|下一章|资源分区)(?:\s|[:：]|$)/m,
      1,
    )[0]
    .split("\n")
    .map((line) => line.trim())
    .filter(
      (line) =>
        line &&
        !/^(?:提交|\d+\s*\/\s*10000|\d+:\d{2}|\d+(?:\.\d+)?x)$/.test(line),
    )
    .join("\n");
}

export function groupLines(group: Group): string[] {
  if (group.kind === "material") return group.questions.map(q => q.stem);
  if (group.kind === "matching")
    return [
      ...group.questions.map((q, i) => String(i + 1) + ". " + q.stem),
      "",
      "配对选项",
      ...group.choices.map((c, i) => String.fromCharCode(65 + i) + ". " + c),
    ];
  if (group.kind === "blanks") {
    return [
      group.passage,
      ...(group.choicesByBlank ?? []).map(
        (options, index) =>
          "空 " + (index + 1) + " · " + (options.join(" / ") || "选项待补"),
      ),
    ];
  }
  return group.questions.flatMap((question, index) => {
    const number =
      group.kind === "speaking" && group.questions.length < group.total
        ? group.page
        : index + 1;
    return [
      number + ". " + question.stem,
      ...question.options.map((text, i) =>
        group.kind === "judgments"
          ? "   " + text
          : "   " + String.fromCharCode(65 + i) + ". " + text,
      ),
      "",
    ];
  });
}

type OralGroup = Extract<Group, { kind: "speaking" }>;

async function collectOralPages(
  doc: Document,
  heading: Heading,
  next: Heading | undefined,
  initial: OralGroup,
) {
  const pages = new Map<number, string>();
  let current = initial;
  function remember(group: OralGroup) {
    if (group.questions.length === group.total)
      group.questions.forEach((q, i) => pages.set(i + 1, q.stem));
    else pages.set(group.page, group.questions[0].stem);
  }
  remember(initial);
  // Only use ordinary pager controls inside this exercise. Never activate a form submission.
  async function move(step: number) {
    const range = doc.createRange();
    range.selectNodeContents(doc.body);
    range.setStartAfter(heading.last);
    if (next) range.setEndBefore(next.node);
    const label =
      step < 0 ? /^(上一个|上一题|Previous)$/i : /^(下一个|下一题|Next)$/i;
    const buttons = Array.from(
      (heading.card || doc).querySelectorAll<HTMLElement>("button,[role=button],a[href^='#'],div,span"),
    ).filter(
      (el) =>
        (el.matches("button,[role=button],a") || !el.children.length && !el.closest("button,[role=button],a,form")) &&
        range.intersectsNode(el) &&
        el.getClientRects().length &&
        !el.matches(":disabled,[aria-disabled=true]") &&
        !(el instanceof HTMLButtonElement && el.form && el.type === "submit") &&
        label.test(
          (el.getAttribute("aria-label") || el.textContent || "").trim(),
        ),
    );
    if (buttons.length !== 1) return false;
    const expected = current.page + step;
    buttons[0].click();
    for (let i = 0; i < 12; i++) {
      await new Promise((resolve) => setTimeout(resolve, 80));
      if (!heading.node.isConnected || (next && !next.node.isConnected))
        return false;
      try {
        const result = await readGroupBetween(doc, heading, next, false);
        if (result.kind !== "speaking" || result.total !== initial.total)
          return false;
        if (result.page !== expected) continue;
        current = result;
        remember(result);
        return true;
      } catch {
        /* Page number and question text may update in separate renders. */
      }
    }
    return false;
  }
  if (pages.size < initial.total && initial.total <= 50) {
    while (current.page > 1 && pages.size < initial.total && (await move(-1))) {
      /* visit earlier prompts */
    }
    while (
      current.page < initial.total &&
      pages.size < initial.total &&
      (await move(1))
    ) {
      /* visit later prompts */
    }
    while (
      current.page !== initial.page &&
      (await move(Math.sign(initial.page - current.page)))
    ) {
      /* restore */
    }
  }
  return {
    lines: [...pages]
      .sort(([a], [b]) => a - b)
      .map(([i, stem]) => i + ". " + stem),
    warning:
      pages.size < initial.total
        ? "口语分页仅收录 " +
          pages.size +
          "/" +
          initial.total +
          " 题，请核对未收录页。"
        : "",
  };
}

export async function scanUnit(
  doc: Document,
  leaf?: string,
): Promise<UnitScan> {
  const sidebar = directoryRoot(doc);
  const unitTitles = Array.from(
    doc.querySelectorAll<HTMLElement>("h1,h2,[role=heading]"),
  )
    .filter(
      (el) =>
        el.getClientRects().length &&
        !sidebar?.contains(el) &&
        !el.closest("aside,nav,[role=navigation],[hidden],[aria-hidden=true]"),
    )
    .map((el) => el.innerText.trim())
    .filter((text) =>
      /^(?:Unit\s*\d+\b|第\s*[\d一二三四五六七八九十]+\s*单元)/i.test(text),
    );
  if (
    new Set(
      unitTitles.map((s) =>
        s
          .match(/^(Unit\s*\d+|第\s*[\d一二三四五六七八九十]+\s*单元)/i)![0]
          .toLowerCase()
          .replace(/\s+/g, ""),
      ),
    ).size > 1
  )
    throw new Error("正文中有多个单元，请先打开一个单元的章节。");
  const title = (unitTitles[0] || doc.title || "当前章节").replace(/\s+/g, " ");
  const path = leaf?.split(" → ") ?? [];
  const headings = chapterHeadings(doc, true, path)
    .filter((h) => !sidebar?.contains(h.node))
    .filter((heading, i, all) => {
      const previous = all[i - 1];
      // A report prompt can give a topic and then a second consecutive "Make a report" instruction.
      if (
        !previous ||
        ![previous, heading].every((h) => /^Make a report\b/i.test(h.direction))
      )
        return true;
      const gap = doc.createRange();
      gap.setStartAfter(previous.last);
      gap.setEndBefore(heading.node);
      return Boolean(gap.toString().trim());
    });
  const target = path.at(-1);
  let from = 0, until = headings.length;
  if (target) {
    const parents = new Set(path.slice(0, -1));
    const positions = headings.map((h, i) => h.direction === target ? i : -1).filter(i => i >= 0);
    let best = -1;
    let matches: number[] = [];
    for (const i of positions) {
      let score = 0;
      for (let j = i - 1; j >= 0; j--) {
        const label = headings[j].direction;
        if (!headings[j].section || /^Task(?:\s+\d+)?$/i.test(label)) continue;
        if (!parents.has(label)) break;
        score++;
      }
      if (score > best) { best = score; matches = []; }
      if (score === best) matches.push(i);
    }
    if (matches.length !== 1) throw new Error("正文中未唯一定位 " + leaf);
    from = matches[0];
    headings[from].node.parentElement?.scrollIntoView({ block:"start", behavior:"instant" });
    const next = headings.findIndex((h, i) => i > from && h.section);
    if (next >= 0) until = next;
  }
  const startUrl = doc.URL;
  const sections: string[] = [];
  const media = newMediaList(doc);
  let task = "",
    groupsRead = 0,
    candidates = 0,
    pending = 0;
  for (const [index, heading] of headings.entries()) {
    if (index < from || index >= until) continue;
    if (!heading.node.isConnected || doc.URL !== startUrl)
      throw new Error("章节正文已切换，请重新扫描。");
    const next = headings[index + 1];
    if (/^Task(?:\s+\d+)?$/i.test(heading.direction)) {
      task = heading.direction;
      // A Task without a recognized instruction still needs a place in the report.
      if (
        next && !next.section
      )
        continue;
      // Plain divs in the textbook sidebar repeat Task labels for the entire book.
      const body = visiblePrompt(doc, heading, next?.node);
      if (!/^(?:\d+[.．、)]|[A-Z][^\n]{15,}[.?!])(?:\s|$)/m.test(body))
        continue;
    } else if (
      heading.section
    ) {
      task = "";
      if (target !== heading.direction || from + 1 < until) continue;
      const text = visiblePrompt(doc, heading, next?.node);
      if (!text) continue;
      sections.push("## " + target, "", text, "");
      continue;
    }
    if (
      /;\s*$/.test(heading.direction) &&
      /^talk about/i.test(heading.direction)
    )
      continue;
    candidates++;
    sections.push(
      "## " + [String(candidates), task].filter(Boolean).join(" · "),
      "",
      heading.direction,
      "",
    );
    let warning = "";
    try {
      const group: Group = await readGroupBetween(doc, heading, headings[index + 1], true);
      if (!groupSize(group)) throw new Error("尚未读到题目。");
      if (group.kind === "speaking") {
        const oral = await collectOralPages(
          doc,
          heading,
          headings[index + 1],
          group,
        );
        sections.push(...oral.lines);
        warning = oral.warning;
      } else {
        if (group.kind !== "material" || group.questions[0].stem !== heading.direction) sections.push(...groupLines(group));
        if (group.kind === "material" && !/^(Work|Make|Give|Deliver|Talk|Use the self-assessment|Discuss|Write|Present)/i.test(heading.direction)) warning = "已保留题块原文，请核对作答形式。";
        if (
          group.kind === "blanks" &&
          group.choicesByBlank?.some((slot) => !slot.length)
        )
          warning = "部分空位的词库待补。";
      }
      groupsRead++;
    } catch (error) {
      warning = error instanceof Error ? error.message : "题面读取失败。";
      // Keep visible prompts when the structured parser cannot verify them.
      const raw = visiblePrompt(doc, heading, next?.node);
      if (raw) sections.push(raw);
      if (
        warning.startsWith("当前题组的作答形式暂未支持") &&
        /^(?:Use the self-assessment checklist|Work (?:together|in pairs|in groups|with a partner)|Make a report|Give a (?:talk|speech|presentation)|Deliver your presentation|Talk about)\b/i.test(
          heading.direction,
        )
      ) {
        groupsRead++;
        warning = "";
      } else if (
        raw &&
        /^Task\s+\d+$/i.test(heading.direction) &&
        /^1[.．、]\s/.test(raw)
      ) {
        groupsRead++;
        warning = "已保留可见题面，请核对该 Task 是否还有未加载的题目。";
      }
    }
    const mediaNote = await media.forGroup(heading, next, candidates);
    if (mediaNote) sections.push("", mediaNote);
    if (warning) {
      pending++;
      sections.push("", "> 待补：" + warning);
    }
    sections.push("");
  }
  if (!candidates && !sections.length)
    throw new Error("当前章节未发现可识别的题组说明。请确认教材正文已加载。");
  if (doc.URL !== startUrl || headings.slice(from, until).some((h) => !h.node.isConnected))
    throw new Error("扫描期间章节正文已更新，请重新扫描。");
  const scope = "范围为当前章节已加载正文；请对照单元目录核对覆盖范围。";
  return {
    title,
    scope,
    groupsRead,
    candidates,
    pending,
    media: media.items,
    markdown: [
      "# " + title + " · 练习题",
      "",
      scope,
      "识别 " +
        candidates +
        " 组，读到题面 " +
        groupsRead +
        " 组，待补 " +
        pending +
        " 组。",
      "",
      ...sections,
    ].join("\n"),
  };
}
