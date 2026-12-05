import {
  catalogInfo,
  catalogBody,
  openCatalogLeaf,
  type Catalog,
} from "./catalog";
import { currentGroup, trackExerciseClicks, type Group } from "./current-group";
import { scanUnit, type UnitScan } from "./unit-scan";
import {
  audioFromPlayer,
  chapterAudio,
  downloadChapterVideo,
  playChapter,
  playThrough,
} from "./audio";
import { unitPlayer } from "./unit-media";

const reader = "https://ucontent.unipus.cn";
const chapter = "https://ipub.unipus.cn";
const request = "webtask:read-listening";
const response = "webtask:listening-result";

export function listenInChapter(win: Window) {
  if (
    win.location.origin !== chapter ||
    !/^\/learner\/textbook\/book\/[^/]+\/chapter\/[^/]+/.test(
      win.location.pathname,
    )
  )
    return;
  trackExerciseClicks(win.document);
  let scanning = false;
  win.addEventListener("message", async (event) => {
    if (
      event.origin !== reader ||
      event.source !== win.parent ||
      event.data?.type !== request ||
      typeof event.data.id !== "string"
    )
      return;
    const envelope = { type: response, id: event.data.id };
    try {
      if (event.data.audio === "unitAudio" || event.data.audio === "unitPlay") {
        if (event.data.expectedPath !== win.location.pathname)
          throw new Error("章节已切换。");
        const player = unitPlayer(win.document, event.data.mediaId);
        if (event.data.audio === "unitPlay") {
          await playThrough(player, () => {});
          win.parent.postMessage({ ...envelope, ended: true }, reader);
        } else {
          const audio = await audioFromPlayer(player);
          win.parent.postMessage({ ...envelope, audio }, reader);
        }
        return;
      }
      if (
        event.data.audio === "catalog" ||
        event.data.audio === "bodyKey" ||
        event.data.audio === "openLeaf"
      ) {
        if (event.data.audio === "openLeaf")
          openCatalogLeaf(
            win.document,
            event.data.expectedPath,
            event.data.mediaId,
          );
        const value =
          event.data.audio === "catalog"
            ? await catalogInfo(win.document, event.data.expectedPath)
            : event.data.audio === "bodyKey"
              ? catalogBody(win.document, event.data.expectedPath)
              : true;
        win.parent.postMessage({ ...envelope, value }, reader);
        return;
      }
      if (event.data.audio === "path") {
        win.parent.postMessage(
          { ...envelope, path: win.location.pathname },
          reader,
        );
        return;
      }
      if (event.data.audio === "unit") {
        if (
          event.data.expectedPath &&
          event.data.expectedPath !== win.location.pathname
        )
          throw new Error("章节地址与目录不一致。");
        if (scanning) throw new Error("当前章节正在扫描。");
        scanning = true;
        try {
          win.parent.postMessage({ ...envelope, scanning: true }, reader);
          const unit = await scanUnit(win.document, event.data.mediaId);
          win.parent.postMessage({ ...envelope, unit }, reader);
        } finally {
          scanning = false;
        }
        return;
      }
      if (event.data.audio === "play") {
        await playChapter(win.document, event.data.view);
        win.parent.postMessage({ ...envelope, ended: true }, reader);
        return;
      }
      if (event.data.audio === "video") {
        win.parent.postMessage(
          {
            ...envelope,
            ...(await downloadChapterVideo(win.document, event.data.view)),
          },
          reader,
        );
        return;
      }
      if (event.data.audio === true) {
        const audio = await chapterAudio(win.document, event.data.view);
        win.parent.postMessage({ ...envelope, audio }, reader);
        return;
      }
      const group = await currentGroup(win.document, event.data.view);
      win.parent.postMessage({ ...envelope, group }, reader);
    } catch (error) {
      win.parent.postMessage(
        {
          ...envelope,
          error: error instanceof Error ? error.message : "题目读取失败。",
        },
        reader,
      );
    }
  });
}

export function readChapter(doc: Document): Promise<Group>;
export function readChapter(doc: Document, audio: true): Promise<Blob>;
export function readChapter(
  doc: Document,
  audio: "video",
): Promise<Blob | undefined>;
export function readChapter(doc: Document, audio: "play"): Promise<void>;
export function readChapter(
  doc: Document,
  mode: "unit",
  expectedPath?: string,
  leaf?: string,
): Promise<UnitScan>;
export function readChapter(doc: Document, mode: "path"): Promise<string>;
export function readChapter(
  doc: Document,
  mode: "unitAudio",
  path: string,
  mediaId: string,
): Promise<Blob>;
export function readChapter(
  doc: Document,
  mode: "unitPlay",
  path: string,
  mediaId: string,
): Promise<void>;
export function readChapter(
  doc: Document,
  mode: "catalog",
  unitHint?: string,
): Promise<Catalog | null>;
export function readChapter(
  doc: Document,
  mode: "bodyKey",
  branch?: string,
): Promise<string>;
export function readChapter(
  doc: Document,
  mode: "openLeaf",
  title: string,
  leaf: string,
): Promise<boolean>;
export async function readChapter(
  doc: Document,
  audio:
    | boolean
    | "video"
    | "play"
    | "unit"
    | "path"
    | "unitAudio"
    | "unitPlay"
    | "catalog"
    | "bodyKey"
    | "openLeaf" = false,
  expectedPath?: string,
  mediaId?: string,
): Promise<Group | Blob | UnitScan | string | void | boolean | Catalog | null> {
  const win = doc.defaultView!;
  const visible = Array.from(doc.querySelectorAll("iframe")).filter(
    (frame) => frame.getClientRects().length,
  );
  const matching = visible.filter((frame) =>
    frame.src.startsWith(chapter + "/learner/textbook/book/"),
  );
  const frames = matching.length ? matching : visible;
  if (frames.length !== 1 || !frames[0].contentWindow)
    throw new Error("请先打开一个教材章节，等题目显示后再试。");
  const source = frames[0].contentWindow;
  const frameUrl = frames[0].src;
  const id = win.crypto.randomUUID();
  return new Promise((resolve, reject) => {
    function finish() {
      win.clearTimeout(timer);
      win.removeEventListener("message", receive);
    }
    function receive(event: MessageEvent) {
      const data = event.data;
      if (
        event.origin !== chapter ||
        event.source !== source ||
        data?.type !== response ||
        data.id !== id
      )
        return;
      if (audio === "unit" && data.scanning === true) {
        win.clearTimeout(timer);
        timer = win.setTimeout(expire, 180000);
        return;
      }
      finish();
      if (!frames[0].isConnected || frames[0].src !== frameUrl)
        return reject(new Error("章节已切换，请重新提取。"));
      if (typeof data.error === "string") return reject(new Error(data.error));
      if (audio === "catalog" || audio === "bodyKey" || audio === "openLeaf")
        return resolve(data.value);
      if (audio === "path")
        return typeof data.path === "string"
          ? resolve(data.path)
          : reject(new Error("章节地址不可用。"));
      if (audio === "unit") {
        const unit = data.unit;
        if (
          typeof unit?.title === "string" &&
          typeof unit.markdown === "string" &&
          typeof unit.scope === "string" &&
          [unit.groupsRead, unit.candidates, unit.pending].every(
            (n) => Number.isSafeInteger(n) && n >= 0,
          ) &&
          unit.groupsRead <= unit.candidates &&
          unit.pending <= unit.candidates
        )
          return resolve(unit);
        return reject(new Error("未收到有效的单元扫描结果。"));
      }
      if (audio === "video" && data.downloaded === true) return resolve();
      if ((audio === "play" || audio === "unitPlay") && data.ended)
        return resolve();
      if (audio) {
        if (data.audio instanceof Blob && data.audio.size > 0)
          return resolve(data.audio);
        return reject(new Error("未收到有效的教材音频。"));
      }
      const group = data.group;
      if (group?.kind === "blanks" && typeof group.passage === "string")
        return resolve(group);
      if (
        group?.kind === "matching" &&
        Array.isArray(group.choices) &&
        group.choices.length &&
        group.choices.every((x: unknown) => typeof x === "string") &&
        Array.isArray(group.questions) &&
        group.questions.length &&
        group.questions.every(
          (q: { stem?: string }) => typeof q?.stem === "string",
        )
      )
        return resolve(group);
      const rows = group?.questions;
      if (
        !["choices", "judgments", "speaking", "heard", "material"].includes(group?.kind) ||
        (group.kind === "speaking" &&
          !(
            (rows?.length === 1 || rows?.length === group.total) &&
            Number.isSafeInteger(group.page) &&
            Number.isSafeInteger(group.total) &&
            group.page >= 1 &&
            group.page <= group.total
          )) ||
        !Array.isArray(rows) ||
        !rows.length ||
        !rows.every(
          (q) =>
            typeof q?.stem === "string" &&
            Array.isArray(q.options) &&
            (group.kind === "judgments"
              ? q.options.join(",") === "T,F"
              : group.kind === "heard"
                ? q.options.length >= 2 && q.options.length <= 26
                : q.options.length === (group.kind === "speaking" || group.kind === "material" ? 0 : 4)) &&
            q.options.every((v: unknown) => typeof v === "string"),
        )
      )
        return reject(new Error("教材返回的题目不完整。"));
      resolve(group);
    }
    function expire() {
      finish();
      reject(new Error("教材内页未响应，请确认油猴已更新并刷新整个教材页。"));
    }
    let timer = win.setTimeout(
      expire,
      audio === "catalog"
        ? 20000
        : [true, "video", "play", "unitPlay", "unitAudio"].includes(audio)
          ? 700000
          : 4000,
    );
    win.addEventListener("message", receive);
    const frame = frames[0];
    const origin = frame.getBoundingClientRect().top + frame.clientTop;
    let top = Math.max(0, -origin);
    let bottom = Math.min(frame.clientHeight, win.innerHeight - origin);
    for (
      let parent = frame.parentElement;
      parent;
      parent = parent.parentElement
    ) {
      if (
        !/auto|scroll|hidden|clip/.test(win.getComputedStyle(parent).overflowY)
      )
        continue;
      const edge =
        parent.getBoundingClientRect().top + parent.clientTop - origin;
      top = Math.max(top, edge);
      bottom = Math.min(bottom, edge + parent.clientHeight);
    }
    source.postMessage(
      {
        type: request,
        id,
        audio,
        expectedPath,
        mediaId,
        view: bottom > top ? { top, bottom } : undefined,
      },
      chapter,
    );
  });
}
