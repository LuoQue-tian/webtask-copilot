/** Render workbook formatting with text nodes, including untrusted model output. */
export function renderAnswer(container: HTMLElement, markdown: string) {
  const doc = container.ownerDocument;
  const body = doc.createDocumentFragment();
  function appendInline(el: HTMLElement, line: string) {
    for (const part of line.split(/(\*\*[^*]+\*\*)/g)) {
      if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
        const bold = doc.createElement("strong");
        bold.textContent = part.slice(2, -2);
        el.append(bold);
      } else el.append(part);
    }
  }
  const lines = markdown.split(/\r?\n/);
  const cells = (row: string) => row.trim().replace(/^\||\|$/g, "").split("|").map(cell => cell.trim());
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line || (i === 0 && line === "# 参考答案与解析")) continue;
    if (line.startsWith("|") && lines[i+1]?.includes("|") && cells(lines[i+1]).every(cell => /^:?-{3,}:?$/.test(cell))) {
      const table = doc.createElement("table");
      const row = (values: string[], tag: "th" | "td") => {
        const tr = table.insertRow();
        for (const value of values) {
          const cell = doc.createElement(tag);
          appendInline(cell, value);
          tr.append(cell);
        }
      };
      row(cells(line), "th");
      i++;
      while (lines[i+1]?.trim().startsWith("|")) row(cells(lines[++i]), "td");
      body.append(table);
      continue;
    }
    const heading = /^(#{1,6})\s+(.+)/.exec(line);
    const element = doc.createElement(heading ? "h" + Math.max(2, heading[1].length) : line.startsWith(">") ? "blockquote" : "p");
    appendInline(element, heading ? heading[2] : line.replace(/^>\s*/, "").replace(/^[-*]\s+/, "• "));
    body.append(element);
  }
  container.replaceChildren(body);
}
