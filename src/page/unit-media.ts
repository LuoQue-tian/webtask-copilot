import type { Heading } from "./current-group";

export interface UnitMedia {
  id: string;
  number: number;
  kind: "audio" | "video";
  groups: number[];
  manualPlayback?: boolean;
}

type Source = { player: HTMLMediaElement; url: string };
const sources = new WeakMap<Document, Map<string, Source>>();
const mediaUrl = (player: HTMLMediaElement) =>
  player.currentSrc || player.src || player.querySelector("source")?.src || "";

export function unitPlayer(doc: Document, id: string) {
  const source = sources.get(doc)?.get(id);
  if (
    !source?.player.isConnected ||
    (source.url && mediaUrl(source.player) !== source.url)
  )
    throw new Error("教材媒体已切换，请重新扫描。");
  if (source.player.mediaKeys) throw new Error("当前媒体受保护。");
  return source.player;
}

export function newMediaList(doc: Document) {
  const players = new Map<string, Source>();
  sources.set(doc, players);
  const items: UnitMedia[] = [];
  let previous: UnitMedia | undefined;
  async function forGroup(
    heading: Heading,
    next: Heading | undefined,
    group: number,
  ) {
    const range = doc.createRange();
    range.selectNodeContents(doc.body);
    range.setStartAfter(heading.last);
    if (next) range.setEndBefore(next.node);
    let candidates = Array.from(
      doc.querySelectorAll<HTMLMediaElement>("audio,video"),
    ).filter(
      (el) =>
        !el.closest(
          "nav,aside,[role=navigation],[hidden],[aria-hidden=true]",
        ) && range.intersectsNode(el),
    );
    if (heading.card) {
      const cardPlayers = Array.from(heading.card.querySelectorAll<HTMLMediaElement>("video,audio"));
      if (cardPlayers.length) candidates = cardPlayers;
    }
    const videoTask = /^(?:watch|view)\b|\bwatch the video\b/i.test(heading.direction);
    if (!candidates.length && videoTask && heading.card) {
      for (let retry = 0; retry < 5 && heading.card.isConnected; retry++) {
        await new Promise(resolve => setTimeout(resolve, 200));
        candidates = Array.from(heading.card.querySelectorAll<HTMLMediaElement>("video,audio"));
        if (candidates.length) break;
      }
    }
    if (!candidates.length && videoTask) {
      const item: UnitMedia = {id:crypto.randomUUID(), number:items.length + 1,
        kind:"video", groups:[group], manualPlayback:true};
      items.push(item);
      previous = undefined;
      return "视频材料 " + item.number + "（手动播放并录制标签页声音）。";
    }
    const expected = /^(?:Listen|Watch)\b/i.test(heading.direction);
    if (!expected && /我的回放/.test(heading.card?.innerText || range.toString()) && /discuss|record|speak|work in pairs/i.test(heading.direction)) {
      previous = undefined;
      return "";
    }
    if (candidates.length !== 1) {
      if (
        !candidates.length &&
        previous &&
        expected &&
        /\bagain\b/i.test(heading.direction) &&
        previous.kind ===
          (/^Watch/i.test(heading.direction) ? "video" : "audio")
      ) {
        previous.groups.push(group);
        return "听力材料 " + previous.number + "（按本组重听说明沿用）。";
      }
      previous = undefined;
      if (candidates.length || expected)
        return (
          "> 转写待补：" +
          (candidates.length
            ? "本组有多个播放器，需确认对应关系。"
            : "本组尚未定位到播放器。")
        );
      return "";
    }
    const player = candidates[0],
      url = mediaUrl(player);
    const kind = player instanceof HTMLVideoElement ? "video" : "audio";
    let item = items.find((m) => {
      const source = players.get(m.id)!;
      return (
        source && m.kind === kind &&
        (source.player === player || (url && source.url === url))
      );
    });
    if (!item) {
      item = {
        id: crypto.randomUUID(),
        number: items.length + 1,
        kind,
        groups: [],
      };
      players.set(item.id, { player, url });
      items.push(item);
    }
    item.groups.push(group);
    previous = item;
    return "听力材料 " + item.number + "。";
  }
  return { items, forGroup };
}
