import { readChapter } from "../page/chapter";
import { audioFromPlayer, playThrough } from "../page/audio";
import { unitPlayer } from "../page/unit-media";
import type { UnitScan } from "../page/unit-scan";
import { recordTabSound } from "./tab-sound";
import { transcribe } from "./speech";

function shareRecording(
  doc: Document,
  controls: HTMLElement,
  label: string,
  kind: "video" | "audio",
  play?: () => Promise<void>,
) {
  return new Promise<Blob>((resolve, reject) => {
    const record = doc.createElement("button");
    const skip = doc.createElement("button");
    const dialog = doc.createElement("dialog");
    record.textContent = "共享教材标签页声音";
    skip.textContent = "跳过这段录音";
    dialog.setAttribute(
      "aria-label",
      kind === "video" ? "视频录音" : "听力录音",
    );
    const finish = doc.createElement("button");
    finish.textContent = "结束录音并转写";
    dialog.append(
      label + (play ? " · 自动取音失败。请选择教材标签页并勾选共享音频。" : " · 请共享教材标签页声音，再手动播放本题视频。播完点击结束录音并转写。"),
      record,
      skip,
    );
    controls.replaceChildren(dialog);
    dialog.showModal();
    record.onclick = async () => {
      record.disabled = skip.disabled = true;
      dialog.close();
      let playback: Promise<void> | undefined;
      let failure: unknown;
      let ended = false;
      try {
        const blob = await recordTabSound((stop) => {
          if (!play) {
            controls.replaceChildren(finish);
            finish.onclick = () => { ended = true; stop(); };
            return;
          }
          playback = play()
            .then(
              () => {
                ended = true;
              },
              (error) => {
                failure = error;
              },
            )
            .finally(stop);
        });
        if (!ended)
          throw failure || new Error("共享提前结束，本段录音未收全。");
        resolve(blob);
      } catch (error) {
        await playback;
        reject(failure || error);
      } finally {
        controls.replaceChildren();
      }
    };
    skip.onclick = () => {
      controls.replaceChildren();
      reject(new Error("已跳过手动录音。"));
    };
    dialog.oncancel = () => skip.click();
  });
}

export function unitTranscriber(
  doc: Document,
  controls: HTMLElement,
  downloads: HTMLElement,
  progress: (text: string) => void,
) {
  let sequence = 0,
    completed = 0,
    missing = 0;
  const cached = new Map<string, { filename: string; text: string }>();
  const pendingAudio = new Map<string, Blob>();
  const extensions: Record<string, string> = {
    "audio/mpeg": "mp3",
    "audio/mp3": "mp3",
    "audio/wav": "wav",
    "audio/x-wav": "wav",
    "audio/mp4": "m4a",
    "audio/ogg": "ogg",
    "audio/webm": "webm",
  };
  async function processChapter(result: UnitScan, path?: string) {
    missing += (result.markdown.match(/^> 转写待补：/gm) ?? []).length;
    for (const media of result.media ?? []) {
      const label =
        "材料 " + media.number + "（第 " + media.groups.join("、") + " 组）";
      result.markdown += "\n### " + label + "\n\n";
      try {
        progress(label + " · 正在提取音频…");
        let audio: Blob;
        try {
          if (media.manualPlayback) throw new Error("可共享教材标签页声音");
          audio = path
            ? await readChapter(doc, "unitAudio", path, media.id)
            : await audioFromPlayer(unitPlayer(doc, media.id));
        } catch (error) {
          if (
            !(error instanceof Error) ||
            (!error.message.includes("可共享教材标签页声音") && !(media.kind === "video" && !/受保护|已切换/.test(error.message))) ||
            !navigator.mediaDevices?.getDisplayMedia
          )
            throw error;
          progress(label + " · 等待共享教材标签页声音。");
          audio = await shareRecording(doc, controls, label, media.kind, media.manualPlayback ? undefined : () =>
            path
              ? readChapter(doc, "unitPlay", path, media.id)
              : playThrough(unitPlayer(doc, media.id), () => {}),
          );
        }
        const bytes = await crypto.subtle.digest(
          "SHA-256",
          await audio.arrayBuffer(),
        );
        const key = Array.from(new Uint8Array(bytes), (b) =>
          b.toString(16).padStart(2, "0"),
        ).join("");
        let saved = cached.get(key);
        if (!saved) {
          const filename =
            "录音-" +
            ++sequence +
            "." +
            (extensions[audio.type.split(";")[0]] || "audio");
          saved = { filename, text: "" };
          cached.set(key, saved);
          const button = doc.createElement("button");
          button.textContent = "保存 " + filename;
          button.onclick = () => {
            const link = doc.createElement("a");
            link.download = filename;
            link.href = URL.createObjectURL(audio);
            link.click();
            setTimeout(() => URL.revokeObjectURL(link.href), 60000);
          };
          downloads.append(button);
        }
        result.markdown += "[听录音](" + saved.filename + ")\n\n";
        progress(label + " · 本机正在转写英文…");
        if (!saved.text) {
          pendingAudio.set(saved.filename, audio);
          saved.text = await transcribe(audio);
        }
        result.markdown += saved.text + "\n";
        completed++;
      } catch (error) {
        missing++;
        result.markdown +=
          "> 转写待补：" +
          (error instanceof Error ? error.message : "录音或转写失败。") +
          "\n";
      }
    }
  }
  return {
    processChapter,
    pendingAudio,
    async fillPending(markdown: string) {
      for (const [filename, audio] of pendingAudio) {
        const link = "[听录音](" + filename + ")";
        if (!markdown.includes(link + "\n\n> 转写待补：")) continue;
        progress("正在补转写 " + filename);
        const cachedText = [...cached.values()].find(item => item.filename === filename);
        const text = cachedText?.text || await transcribe(audio);
        if (cachedText) cachedText.text = text;
        markdown = markdown.replace(/(\[听录音\]\([^\n)]+\)\n\n)> 转写待补：[^\n]*/g,
          (original, prefix: string) => prefix.trim() === link ? prefix + text : original);
      }
      return markdown;
    },
    summary: () => "转写完成 " + completed + " 段，待补 " + missing + " 项。",
  };
}
