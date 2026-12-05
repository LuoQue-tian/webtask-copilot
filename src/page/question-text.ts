/** A graded speaking card can interleave each prompt with playback and feedback. */
export function questionText(source: string) {
  return source.replace(/^[ \t]*(?:我的回放|AI\s*评分|参考答案|正确答案|答案解析|答案)[ \t]*[:：]?[ \t]*\r?$[\s\S]*?(?=^\s*\d+[.．、)]\s+[A-Za-z]|^#{1,6} |^> |^\[听录音\]|^听力材料 \d+|(?![\s\S]))/gm, "");
}
