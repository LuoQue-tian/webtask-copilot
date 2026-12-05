import { renderAnswer } from "./answer-reader";
declare function GM_getValue<T>(key: string, fallback: T): T;
declare function GM_setValue(key: string, value: unknown): void;
import { currentGroup, groupSize, type Group } from "../page/current-group";
import styles from "./widget.css?inline";
import { readChapter } from "../page/chapter";
import { scanUnit, groupLines, type UnitScan } from "../page/unit-scan";
import { collectReaderUnit } from "../page/unit-directory";
import { unitTranscriber } from "./unit-speech";
import { transcribe } from "./speech";
import { recordTabSound } from "./tab-sound";
import { answerWorkbook, workbookParts, listModels, defaultModel } from "../ai/deepseek";
import { enablePanelLayout } from "./panel-layout";
import { detectPage, type PageType } from "../page/page-detector";
import { watchPage } from "../page/watch-page";

const pageLabels: Record<PageType, string> = {
  course_reader: "教材学习页",
  course_list: "课程列表",
  assignment_list: "作业列表",
  assignment_detail: "作业详情",
  unknown: "未知页面",
};

const hostId = "webtask-copilot-widget";
declare const __WEBTASK_VERSION__: string;

export function mountWidget(doc: Document): void {
  if (!doc.body || doc.getElementById(hostId)) return;

  const localLayout =
    doc.location.protocol === "file:" &&
    doc.body.hasAttribute("data-webtask-layout-preview");
  const host = doc.createElement("div");
  host.id = hostId;
  const root = host.attachShadow({ mode: "open" });
  const style = doc.createElement("style");
  style.textContent = styles;

  const toggle = doc.createElement("button");
  toggle.type = "button";
  toggle.className = "launcher";
  toggle.textContent = "WebTask 助手";
  toggle.setAttribute("aria-controls", "panel");
  toggle.setAttribute("aria-expanded", "false");

  const panel = doc.createElement("section");
  panel.id = "panel";
  panel.hidden = true;
  panel.setAttribute("aria-labelledby", "panel-title");

  const title = doc.createElement("h2");
  title.id = "panel-title";
  title.textContent = "WebTask 助手";
  const version = doc.createElement("small");
  version.className = "running-version";
  version.textContent = "v" + __WEBTASK_VERSION__;
  version.title = "此标签页正在运行的助手版本";
  title.append(" ", version);
  const fitPanel = enablePanelLayout(panel, title);
  const status = doc.createElement("dl");
  status.setAttribute("aria-live", "polite");
  const [platform, page, recognition] = [
    "当前平台",
    "页面类型",
    "识别状态",
  ].map((label) => {
    const term = doc.createElement("dt");
    term.textContent = label;
    const value = doc.createElement("dd");
    status.append(term, value);
    return value;
  });
  const close = doc.createElement("button");
  close.type = "button";
  close.textContent = "收起面板";

  function setOpen(open: boolean): void {
    panel.hidden = !open;
    if (typeof GM_setValue === "function")
      GM_setValue("webtask-panel-open", open);
    if (open) fitPanel();
    toggle.setAttribute("aria-expanded", String(open));
    (open ? close : toggle).focus();
  }

  toggle.addEventListener("click", () => setOpen(panel.hidden));
  close.addEventListener("click", () => setOpen(false));
  root.addEventListener("keydown", (event) => {
    if (
      event instanceof KeyboardEvent &&
      event.key === "Escape" &&
      !panel.hidden
    ) {
      event.stopPropagation();
      setOpen(false);
    }
  });

  panel.append(title, status, close);
  const refreshButton = doc.createElement("button");
  refreshButton.type = "button";
  refreshButton.textContent = "刷新助手";
  refreshButton.title = "重新识别页面并读取当前题组";
  const extract = doc.createElement("button");
  extract.type = "button";
  extract.textContent = "提取本组";
  const message = doc.createElement("p");
  message.setAttribute("role", "status");
  let groupData: Group | undefined;
  function saveGroup(select = true) {
    if (!groupData) return;
    const lines = [
      "# 本组练习题",
      "",
      ...(groupData.kind !== "blanks" && groupData.label
        ? [groupData.label, ""]
        : []),
      ...groupLines(groupData),
    ];
    if (transcribedGroup && transcribedGroup === extractedGroup)
      lines.push("", "## 听力转写", "", transcript.textContent || "");
    put("本组", "本组", lines.join("\n"), select);
  }
  async function loadGroup(manualRefresh: boolean) {
    if (extract.disabled) return;
    extract.disabled = refreshButton.disabled = true;
    message.hidden = false;
    message.textContent = "正在读取教材…";
    try {
      const group = localLayout
        ? await currentGroup(doc)
        : await readChapter(doc);
      const signature = JSON.stringify(group);
      if (signature !== extractedGroup) {
        transcript.textContent = "";
        transcribedGroup = "";
        audioStatus.textContent = "";
      }
      groupData = group;
      extractedGroup = signature;
      saveGroup();
      message.textContent =
        "已提取 " +
        groupSize(group) +
        (group.kind === "blanks" ? " 个空" : " 道题");
    } catch (error) {
      message.textContent =
        (error instanceof Error
          ? error.message
          : "提取失败，请重新打开章节。") +
        (manualRefresh && extractedGroup ? "（仍显示上次提取结果）" : "");
    } finally {
      extract.disabled = refreshButton.disabled = false;
    }
  }
  extract.onclick = () => loadGroup(false);
  const audioTools = doc.createElement("div");
  const speech = doc.createElement("button");
  speech.textContent = "转写英文原文";
  const save = doc.createElement("button");
  save.textContent = "保存音频";
  const video = doc.createElement("button");
  video.textContent = "下载视频";
  const audioStatus = doc.createElement("p");
  audioStatus.setAttribute("role", "status");
  const transcript = doc.createElement("div");
  transcript.style.whiteSpace = "pre-line";
  let extractedGroup = "",
    transcribedGroup = "";
  let pendingShare: { group: string; download: boolean } | undefined;
  async function runAudio(download: boolean, originalVideo = false) {
    video.disabled = speech.disabled = save.disabled = true;
    audioStatus.textContent =
      "正在读取教材媒体；若需要按播放提取，播完会自动结束。";
    let haveAudio = false;
    try {
      const groupRequest = download
        ? ""
        : readChapter(doc).then(
            (g) => JSON.stringify(g),
            () => "",
          );
      const share = async () => {
        let playbackError: unknown;
        audioStatus.textContent =
          "请选择教材标签页并勾选共享音频，视频会自动从头播放。";
        const blob = await recordTabSound((stop) => {
          audioStatus.textContent = "正在提取播放声音，播完后自动处理。";
          void readChapter(doc, "play")
            .catch((error) => {
              playbackError = error;
            })
            .finally(stop);
        });
        if (playbackError) throw playbackError;
        return blob;
      };
      const retryShare =
        !originalVideo &&
        pendingShare?.group === extractedGroup &&
        pendingShare.download === download;
      pendingShare = undefined;
      let blob: Blob;
      if (retryShare) blob = await share();
      else {
        try {
          const media = originalVideo
            ? await readChapter(doc, "video")
            : await readChapter(doc, true);
          if (!media) {
            audioStatus.textContent =
              "教材视频已下载，可在 Edge 下载列表查看。";
            return;
          }
          blob = media;
        } catch (error) {
          if (
            originalVideo ||
            !String(error).includes("共享教材标签页") ||
            typeof navigator.mediaDevices?.getDisplayMedia !== "function"
          )
            throw error;
          if (!navigator.userActivation?.isActive) {
            pendingShare = { group: extractedGroup, download };
            throw new Error(
              "Edge 需要你再次点击同一个按钮以授权共享教材标签页声音。",
            );
          }
          blob = await share();
        }
      }
      haveAudio = true;
      const sourceGroup = await groupRequest;
      if (download) {
        const extension: Record<string, string> = {
          "video/mp4": "mp4",
          "video/webm": "webm",
          "video/ogg": "ogv",
          "video/quicktime": "mov",
          "audio/mpeg": "mp3",
          "audio/mp3": "mp3",
          "audio/wav": "wav",
          "audio/x-wav": "wav",
          "audio/ogg": "ogg",
          "audio/mp4": "m4a",
          "audio/webm": "webm",
        };
        const link = doc.createElement("a");
        link.href = URL.createObjectURL(blob);
        link.download =
          (originalVideo ? "教材视频." : "教材听力.") +
          (extension[blob.type.split(";")[0]] ??
            (originalVideo ? "video" : "audio"));
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 60000);
        audioStatus.textContent = "已请求下载，可在 Edge 下载列表查看。";
      } else {
        audioStatus.textContent = "本机正在识别英文语音…";
        const text = await transcribe(blob);
        if (!sourceGroup || extractedGroup !== sourceGroup)
          throw new Error("当前题组已变化，请重新提取本组并转写。");
        transcript.textContent = text;
        transcribedGroup = sourceGroup;
        saveGroup(false);
        audioStatus.textContent = "英文转写完成 · 时间为每段开始位置";
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : "音频处理失败。";
      audioStatus.textContent =
        haveAudio && !download
          ? "音频已提取，英文转写失败。" + message
          : message;
    } finally {
      video.disabled = speech.disabled = save.disabled = false;
    }
  }
  speech.onclick = () => runAudio(false);
  save.onclick = () => runAudio(true);
  video.onclick = () => runAudio(true, true);
  audioTools.append(speech, save, video, audioStatus, transcript);
  function action(label: string, fn: () => void) {
    const el = doc.createElement("button");
    el.type = "button";
    el.textContent = label;
    el.onclick = fn;
    return el;
  }
  type Sheet = {
    name: string;
    md: string;
    answer: string;
    completed: string[];
    progress: string;
    busy: boolean;
    error: string;
  };
  const sheets = new Map<string, Sheet>();
  const picker = doc.createElement("select");
  picker.setAttribute("aria-label", "选择题目文档");
  const sourcePreview = doc.createElement("pre"),
    answerPreview = doc.createElement("pre");
  for (const el of [sourcePreview, answerPreview]) {
    el.style.whiteSpace = "pre-wrap";
    el.style.overflowWrap = "anywhere";
  }
  function preview(label: string, content: HTMLElement) {
    const el = doc.createElement("details"),
      summary = doc.createElement("summary");
    summary.textContent = label;
    el.append(summary, content);
    return el;
  }
  const sourceDetails = preview("预览题目 Markdown", sourcePreview);
  const answerDetails = preview("预览参考答案与解析", answerPreview);
  let reader: Window | null = null;
  let reading: Sheet | undefined;
  let windowStatus: HTMLElement | undefined;
  let windowContent: HTMLElement | undefined;
  let renderedAnswer: string | undefined;
  function refreshReader() {
    if (!reader || reader.closed || !reading) return;
    if (windowStatus) windowStatus.textContent = reading.error || reading.progress;
    if (windowContent && renderedAnswer !== reading.answer) {
      renderAnswer(windowContent, reading.answer);
      renderedAnswer = reading.answer;
    }
  }
  const openReader = action("在独立小窗查看答案", () => {
    const sheet = sheets.get(picker.value);
    if (!sheet) return;
    if (!reader || reader.closed || !windowContent?.isConnected || windowContent.ownerDocument.defaultView !== reader) {
      reader = doc.defaultView!.open("", "_blank", "popup,width=780,height=760,resizable=yes,scrollbars=yes");
      if (!reader) { notice.textContent = "Edge 已拦截小窗，可在下方展开答案预览。"; return; }
      reader.opener = null;
    }
    reading = sheet;
    const page = reader.document;
    page.title = sheet.name + " · 参考答案与解析";
    const title = page.createElement("h1");
    title.textContent = page.title;
    title.style.fontSize = "1.4rem";
    windowStatus = page.createElement("p");
    windowStatus.setAttribute("role","status");
    renderedAnswer = undefined;
    const style = page.createElement("style");
    style.textContent = "body{color:#1e293b}h2{margin-top:2em;border-bottom:1px solid #cbd5e1}table{border-collapse:collapse;width:100%}th,td{border:1px solid #cbd5e1;padding:.5em;text-align:left}th{background:#eff4fb}blockquote{margin:1em 0;padding-left:1em;border-left:3px solid #94a3b8}main p{margin:.5em 0}";
    page.head.querySelector("style")?.remove();
    page.head.append(style);
    windowContent = page.createElement("main");
    windowContent.style.cssText = "white-space:pre-wrap;overflow-wrap:anywhere;font:inherit";
    page.body.style.cssText = "max-width:52rem;margin:auto;padding:24px;font:16px/1.7 system-ui,sans-serif";
    page.body.replaceChildren(title,windowStatus,windowContent);
    refreshReader();
    reader.focus();
  });
  function download(suffix: string, answer = false) {
    const sheet = sheets.get(picker.value);
    if (!sheet) return;
    const a = doc.createElement("a");
    a.href = URL.createObjectURL(
      new Blob([answer ? sheet.answer : sheet.md], {
        type: "text/markdown;charset=utf-8",
      }),
    );
    a.download = sheet.name.replace(/[\\/:*?"<>|]/g, "_") + suffix + ".md";
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  }
  const exportSource = action("下载练习题 .md", () => download("-练习题"));
  const exportAnswer = action("下载参考答案与解析 .md", () =>
    download("-参考答案与解析", true),
  );
  const notice = doc.createElement("p");
  notice.setAttribute("role", "status");
  const model = doc.createElement("select");
  model.setAttribute("aria-label", "文本模型");
  const savedModel =
    typeof GM_getValue === "function"
      ? GM_getValue("webtask-text-model", defaultModel)
      : defaultModel;
  model.add(new Option(savedModel, savedModel));
  model.onchange = () => GM_setValue("webtask-text-model", model.value);
  function key() {
    return typeof GM_getValue === "function"
      ? GM_getValue("deepseek-api-key", "")
      : "";
  }
  const configure = action("配置 API Key", () => {
    const value = doc.defaultView!.prompt("输入 DeepSeek API Key");
    if (value?.trim()) {
      GM_setValue("deepseek-api-key", value.trim());
      connection.textContent = "密钥已配置";
    }
  });
  const connection = doc.createElement("p");
  connection.textContent = key() ? "密钥已配置" : "尚未配置 API Key";
  const connect = action("测试连接", async () => {
    try {
      const ids = await listModels(key());
      const old = model.value;
      model.replaceChildren(...ids.map((id) => new Option(id, id)));
      if (ids.includes(old)) model.value = old;
      GM_setValue("webtask-text-model", model.value);
      connection.textContent = "连接成功";
    } catch (e) {
      connection.textContent = (e as Error).message;
    }
  });
  const generate = action("发送至 DeepSeek 生成参考答案与解析", async () => {
    const sheet = sheets.get(picker.value);
    if (!sheet || sheet.busy) return;
    if (!key()) {
      sheet.error = "请先在设置中配置 API Key。";
      render();
      return;
    }
    sheet.busy = true;
    sheet.error = "";
    render();
    try {
      const parts = workbookParts(sheet.md);
      const selectedModel = model.value;
      const credential = key();
      if (sheet.completed.length === parts.length) {
        sheet.completed = [];
        sheet.answer = "";
      }
      for (let i = sheet.completed.length; i < parts.length; i++) {
        const part = parts[i];
        sheet.progress = "第 " + (i + 1) + "/" + parts.length + " 节 · " + (part.title || sheet.name);
        render();
        const result = part.missing || await answerWorkbook(credential, selectedModel, part.source);
        const body = result.split("\n").filter(line =>
          !/^# .*参考答案/.test(line) && (!part.title || line.trim() !== "## " + part.title)
        ).join("\n").trim() || result;
        sheet.completed.push([part.title && "## " + part.title, body].filter(Boolean).join("\n\n"));
        sheet.answer = "# 参考答案与解析\n\n" + sheet.completed.join("\n\n");
        render();
      }
      sheet.progress = "已生成 " + parts.length + "/" + parts.length + " 节";
      if (sheet === sheets.get(picker.value)) answerDetails.open = true;
    } catch (e) {
      sheet.error = sheet.progress + "：" + (e as Error).message + " 再次点击生成可从本节继续。";
    } finally {
      sheet.busy = false;
      render();
    }
  });
  function render() {
    const sheet = sheets.get(picker.value);
    unitDownloads.hidden = picker.value !== "单元";
    if (!scan.disabled) scanBox.hidden = picker.value !== "单元" || !scanCount.textContent;
    unitStatus.hidden = picker.value !== "单元" && !scan.disabled;
    message.hidden = picker.value === "单元";
    picker.hidden =
      exportSource.hidden =
      sourceDetails.hidden =
      generate.hidden =
        !sheet;
    generate.disabled = !!sheet?.busy;
    openReader.hidden = !sheet;
    refreshReader();
    answerDetails.hidden = exportAnswer.hidden = !sheet?.answer;
    sourcePreview.textContent = sheet?.md || "";
    answerPreview.textContent = sheet?.answer || "";
    notice.textContent = sheet?.busy
      ? sheet.progress || "正在生成参考答案与解析…"
      : sheet?.error || sheet?.progress || "";
  }
  function put(slot: string, name: string, md: string, select: boolean) {
    if (!sheets.has(slot)) picker.add(new Option(slot + "练习题", slot));
    if (sheets.get(slot)?.md !== md)
      sheets.set(slot, { name, md, answer: "", completed: [], progress:"", busy: false, error: "" });
    if (select) {
      picker.value = slot;
      sourceDetails.open = true;
    }
    render();
  }
  picker.onchange = () => {
    sourceDetails.open = true;
    render();
  };
  const unitStatus = doc.createElement("p");
  unitStatus.setAttribute("role", "status");
  const scanProgress = doc.createElement("progress");
  scanProgress.setAttribute("aria-label","单元目录扫描进度");
  const scanCount = doc.createElement("strong");
  const scanPath = doc.createElement("span");
  const scanBox = doc.createElement("div");
  scanBox.className = "scan-progress";
  scanBox.hidden = true;
  scanBox.append(scanCount, scanProgress, scanPath);
  const recordingControls = doc.createElement("div");
  const unitDownloads = doc.createElement("div");
  const scan = action("提取本单元", async () => {
    if (scan.disabled) return;
    scan.disabled = true;
    unitStatus.hidden = false;
    scanBox.hidden = false;
    scanCount.textContent = "正在读取目录";
    scanProgress.removeAttribute("value");
    scanPath.textContent = "";
    let unit: UnitScan;
    unitStatus.textContent = "正在按正文顺序读取本章题组…";
    const newDownloads = doc.createElement("div");
    const progress = (text: string) => {
      unitStatus.textContent = text;
    };
    const speechQueue = unitTranscriber(
      doc,
      recordingControls,
      newDownloads,
      progress,
    );
    try {
      if (localLayout) {
        unit = await scanUnit(doc);
        await speechQueue.processChapter(unit);
      } else {
        unit = await collectReaderUnit(
          doc,
          (text, done, total) => {
            scanPath.textContent = text;
            if (done !== undefined && total) {
              scanProgress.max = total;
              scanProgress.value = done;
              scanCount.textContent = "目录扫描　" + done + " / " + total;
            }
            unitStatus.textContent = "正在读取题面与媒体…";
          },
          speechQueue.processChapter,
        );
      }
      unitStatus.textContent =
        unit.title +
        " · 扫描 " +
        unit.candidates +
        " 组，读到题面 " +
        unit.groupsRead +
        " 组，待补 " +
        unit.pending +
        " 组。" +
        speechQueue.summary() +
        unit.scope;
      if (!scanProgress.hasAttribute("value")) {scanProgress.max = 1; scanProgress.value = 1;}
      scanCount.textContent = "扫描结束 · " + (scanProgress.max > 1 ? scanProgress.value + "/" + scanProgress.max + " 项" : "当前章节");
      const retry = action("补转写已提取的录音", async () => {
        const sheet = sheets.get("单元");
        if (!sheet || sheet.busy || scan.disabled) return;
        retry.disabled = scan.disabled = sheet.busy = true;
        render();
        try {
          const md = await speechQueue.fillPending(sheet.md);
          if (md !== sheet.md) {
            sheet.md = md;
            sheet.completed = [];
            sheet.answer = sheet.progress = sheet.error = "";
          }
          retry.hidden = true;
          unitStatus.textContent = "已将缓存录音的转写写入练习题，可重新下载或生成解析。其余待补项请查看预览。";
        } catch (error) {
          unitStatus.textContent = (error as Error).message + " 本页录音已保留，可再次补转写。";
        } finally {
          retry.disabled = scan.disabled = sheet.busy = false;
          render();
        }
      });
      retry.hidden = ![...speechQueue.pendingAudio.keys()].some(name => unit.markdown.includes("[听录音](" + name + ")\n\n> 转写待补："));
      unitDownloads.replaceChildren(retry, newDownloads);
      put("单元", unit.title, unit.markdown, true);
    } catch (error) {
      unitStatus.textContent =
        error instanceof Error ? error.message : "本章扫描失败。";
      scanCount.textContent = "扫描中断";
      if (!scanProgress.hasAttribute("value")) scanProgress.value = 0;
    } finally {
      scan.disabled = false;
    }
  });
  scan.title = "按单元目录扫描题组；目录无法识别时扫描当前章，可导出 Markdown";
  const tools = doc.createElement("div");
  tools.className = "toolbar";
  scan.className = "primary";
  tools.append(scan, extract, refreshButton);
  const pageBody = doc.createElement("article");
  pageBody.className = "workspace-view";
  const controls = preview("音频与转写", audioTools);
  const importFile = doc.createElement("input");
  importFile.type = "file";
  importFile.accept = ".md,.markdown,text/markdown";
  importFile.hidden = true;
  const importButton = action("打开已有练习题 .md", () => importFile.click());
  importFile.onchange = async () => {
    const file = importFile.files?.[0];
    if (!file) return;
    try {
      const md = await file.text();
      if (!md.trim()) throw new Error("练习题文件为空。");
      put("导入", file.name.replace(/\.(md|markdown)$/i, ""), md, true);
    } catch (error) { notice.textContent = (error as Error).message; }
    importFile.value = "";
  };
  pageBody.append(
    tools,
    message,
    scanBox, unitStatus,
    recordingControls,
    unitDownloads,
    controls,
    importButton, importFile, picker,
    sourceDetails,
    exportSource,
    generate,
    notice, openReader,
    answerDetails,
    exportAnswer,
  );
  const settings = doc.createElement("article");
  settings.className = "workspace-view";
  settings.hidden = true;
  settings.append(status, configure, connect, model, connection);
  const rail = doc.createElement("nav");
  rail.setAttribute("aria-label","工作区");
  rail.append(
    action("题目", () => {
      settings.hidden = true;
      pageBody.hidden = false;
    }),
    action("设置", () => {
      settings.hidden = false;
      pageBody.hidden = true;
    }),
  );
  rail.firstElementChild?.setAttribute("aria-pressed", "true");
  rail.addEventListener("click", event => {
    for (const button of Array.from(rail.children)) button.setAttribute("aria-pressed", String(button === event.target));
  });
  const layout = doc.createElement("div");
  layout.className = "layout";
  const main = doc.createElement("main");
  main.append(pageBody, settings);
  layout.append(main, rail);
  const bar = doc.createElement("header");
  close.className = "collapse";
  close.textContent = "−";
  close.setAttribute("aria-label", "收起面板");
  bar.append(title, close);
  panel.replaceChildren(bar, layout);
  render();
  root.append(style, panel, toggle);
  doc.body.append(host);
  const win = doc.defaultView!;
  const refresh = () => {
    if (!host.isConnected && doc.body) doc.body.append(host);
    const context = detectPage(doc);
    extract.hidden =
      !localLayout &&
      (context.platformId !== "ucampus" ||
        context.pageType !== "course_reader");
    audioTools.hidden = extract.hidden;
    scan.hidden = extract.hidden;
    controls.hidden = extract.hidden;
    refreshButton.disabled = extract.hidden;
    platform.textContent =
      context.platformId === "ucampus"
        ? "U 校园"
        : context.platformId === "local-preview"
          ? "本地验收平台"
          : "未知平台";
    page.textContent = pageLabels[context.pageType];
    recognition.textContent =
      context.pageType === "unknown" ? "未匹配" : "已识别";
  };
  let stop = watchPage(doc, refresh);
  refreshButton.onclick = () => {
    refresh();
    if (!extract.hidden) void loadGroup(true);
    else message.textContent = "助手已刷新 · 已重新识别当前页面。";
  };
  win.addEventListener("pagehide", () => stop());
  win.addEventListener("pageshow", (event) => {
    if (event.persisted) {
      stop();
      stop = watchPage(doc, refresh);
    }
  });
}
