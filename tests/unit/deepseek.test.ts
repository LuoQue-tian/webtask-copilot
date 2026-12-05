import { afterEach, expect, it, vi } from "vitest";
import { answerWorkbook, workbookParts, deepseek } from "../../src/ai/deepseek";

afterEach(() => vi.unstubAllGlobals());
it.each(["9:59", "0:18"])("校验回听时间 %s 是否来自输入转写", async (stamp) => {
  vi.stubGlobal(
    "GM_xmlhttpRequest",
    vi.fn((opts) =>
      opts.onload({
        status: 200,
        responseText: JSON.stringify({
          choices: [
            {
              finish_reason: "stop",
              message: {
                content: JSON.stringify({
                  answer: "参考词",
                  needsReview: true,
                  explanation: "根据上下文核对。",
                  points: ["关键词"],
                  listenAt: [stamp],
                }),
              },
            },
          ],
        }),
      }),
    ),
  );
  const result = deepseek.study("local-test", {
    task: "讲解本题",
    question: "Q",
    transcript: "[0:18] English sample",
  });
  if (stamp === "0:18")
    await expect(result).resolves.toContain("建议回听 0:18");
  else await expect(result).rejects.toThrow("回听时间");
});
it("超时返回可读提示", async () => {
  vi.stubGlobal(
    "GM_xmlhttpRequest",
    vi.fn((opts) => opts.ontimeout()),
  );
  await expect(deepseek.test("local-test")).rejects.toThrow("超时");
});

it("练习册生成请求要求逐题输出英文示例、翻译与解析", async () => {
  const source = "# Practice\nDescribe a job you would like to do.";
  vi.stubGlobal("GM_xmlhttpRequest", vi.fn(opts => {
    const { messages } = JSON.parse(opts.data);
    expect(messages[0].content).toMatch(/英文参考回答.*中文翻译.*中文解析/);
    expect(messages[1]).toEqual({role: "user", content: source});
    opts.onload({status: 200, responseText: JSON.stringify({choices: [
      {finish_reason: "stop", message: {content: "# 参考答案与解析"}}
    ]})});
  }));
  await expect(answerWorkbook("test-key","test-model",source)).resolves.toBe("# 参考答案与解析");
});

it("按目录分批，保留所属转写和缺失说明", () => {
  const md = "# Unit 4\r\n## A → Task 1\r\nQ1\r\n### 材料 1\r\n[0:00] audio\r\n## B → Task 1\r\n> 待核对：题面未加载。";
  const parts = workbookParts(md);
  expect(parts.map(p => p.title)).toEqual(["A → Task 1","B → Task 1"]);
  expect(parts[0].source).toContain("[0:00] audio");
  expect(parts[1].source).not.toContain("audio");
  expect(parts[1].missing).toContain("题面未加载");
  expect(workbookParts("# 本组\n题干\n## 听力转写\n[0:00] audio")).toHaveLength(1);
});
it("输出达到上限时续写同一题组", async () => {
  let calls = 0;
  vi.stubGlobal("GM_xmlhttpRequest", vi.fn(opts => {
    const messages = JSON.parse(opts.data).messages;
    if (calls++) expect(messages.at(-2)).toEqual({role:"assistant",content:"A"});
    opts.onload({status:200,responseText:JSON.stringify({choices:[{
      message:{content:calls === 1 ? "A":"B"}, finish_reason:calls === 1 ? "length":"stop"
    }]})});
  }));
  await expect(answerWorkbook("key","model","Q")).resolves.toBe("AB");
});

it("第七单元的学习目标无需请求模型，口语评分后保留下一题和转写", () => {
  const parts = workbookParts("# Unit 7\n当前单元目录已读取 17/17\n## Learning objectives\n识别 0 组，读到题面 0 组，待补 0 组。\n## After you listen\n1. Why?\n我的回放：\nAI 评分\n旧点评\n答案\nold answer\n2. Which one?\n### 材料 1\n[0:02] original audio");
  expect(parts[0].missing).toMatch(/无练习题/);
  expect(parts[1].source).toContain("2. Which one?");
  expect(parts[1].source).toContain("[0:02] original audio");
  expect(parts[1].source).not.toMatch(/17\/17|旧点评|old answer/);
});
it("HTTP 408 只重试当前请求一次", async () => {
  const requests: string[] = [];
  vi.stubGlobal("GM_xmlhttpRequest", vi.fn(opts => {
    requests.push(opts.data);
    if (requests.length === 1) opts.onerror({status:408});
    else opts.onload({status:200,responseText:JSON.stringify({choices:[
      {finish_reason:"stop",message:{content:"本节答案"}}
    ]})});
  }));
  await expect(answerWorkbook("key","model","第二节")).resolves.toBe("本节答案");
  expect(requests).toHaveLength(2);
  expect(requests[0]).not.toBe(requests[1]);
});

it("整组持续返回 408 时按两题恢复，保留配对选项和听力转写", async () => {
  const seen: string[] = [];
  vi.stubGlobal("GM_xmlhttpRequest", vi.fn(opts => {
    const body = JSON.parse(opts.data);
    expect(body.stream).toBe(true);
    const prompt = body.messages[1].content;
    expect(prompt).toContain("C. Third");
    expect(prompt).toContain("[0:02] recording");
    if (!prompt.includes("仅回答原题号")) return opts.onload({status:408,responseText:""});
    const range = prompt.match(/仅回答原题号 ([\d、]+)/)[1];
    seen.push(range);
    const chunk = JSON.stringify({choices:[{delta:{content:range},finish_reason:"stop"}]});
    opts.onload({status:200,responseText:": keep-alive\n\ndata: "+chunk+"\n\ndata: [DONE]\n"});
  }));
  await expect(answerWorkbook("key","deepseek-flash","1. One\n2. Two\n3. Three\nC. Third\n[0:02] recording")).resolves.toBe("1、2\n\n3");
  expect(seen).toEqual(["1、2","3"]);
});
