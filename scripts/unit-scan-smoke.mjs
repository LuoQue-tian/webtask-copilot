/* global window, document, AudioContext, MediaStream */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { chromium } from "playwright-core";

// Exercise the installed userscript entry points with two routed fixture origins.
const script = await readFile(
  new URL("../dist/webtask-copilot.user.js", import.meta.url),
  "utf8",
);
const reader = "https://ucontent.unipus.cn/_ipublishpc_default/pc.html";
const base = "https://ipub.unipus.cn/learner/textbook/book/fixture/chapter/";
const chapter = (name) => base + name;
const link = (name) =>
  '<a href="' + chapter(name) + '" target="book">' + name + "</a>";
const first = [
  "<div>" +
    "<div>Task 1</div><div>Task 2</div>".repeat(41) +
    "<div>Task 1</div></div>",
  "<div>talk about and compare sample jobs;</div><p>Opening up</p>",
  "<h2>Task 1</h2><h3>Listen to the passage and decide whether the statements are true or false.</h3>",
  '<audio src="/sample.wav"></audio>',
  "<p>1. The library opens at nine.</p><p>T F</p>",
  "<h2>Task 2</h2><h3>Listen to the passage and fill in the blanks.</h3><p>It opens at (1) ______.</p>",
  "<h2>Task 3</h2><h3>Read the diagram and label it.</h3>",
  "<h2>Task 4</h2><h3>Listen to the recording and match the jobs with their descriptions.</h3><p>1.</p><p>Editors</p><p>2.</p><p>Teachers</p><p>A.</p><p>Teach classes</p><p>B.</p><p>Edit copy</p>",
  "<h2>Task 5</h2><p>提交</p><h3>Survey your classmates about the jobs. Ask the following questions.</h3><p>1. Which job?</p><p>A. One</p><p>B. Two</p><p>C. Three</p><p>D. Four</p><p>0/ 10000</p>",
  "<h2>Task 6</h2><h3>Work in pairs or groups and compare your findings.</h3>",
].join("");
const second = [
  "<h2>Task 1</h2><h3>Discuss the questions.</h3>",
  '<div id="pager"></div><div id="prompt"></div><div>准备时长</div>',
  '<button type="button" id="prev">上一题</button><button type="button" id="next">下一题</button>',
  "<script>let page=2;function show(){pager.textContent=page+' / 3';promptEl.textContent=page+'. Oral prompt '+page+'?';}const promptEl=document.querySelector('#prompt');prev.onclick=()=>{page--;show()};next.onclick=()=>{page++;show()};show()</script>",
].join("");
const browser = await chromium.launch({ channel: "msedge" });
try {
  const page = await browser.newPage();
  const visits = [];
  let transcriptions = 0;
  const liveWav = process.env.WEBTASK_TEST_WAV;
  const wav = liveWav ? await readFile(liveWav) : Buffer.alloc(44 + 32000);
  if (!liveWav) {
    wav.write("RIFF");
    wav.writeUInt32LE(wav.length - 8, 4);
    wav.write("WAVEfmt ", 8);
    wav.writeUInt32LE(16, 16);
    wav.writeUInt16LE(1, 20);
    wav.writeUInt16LE(1, 22);
    wav.writeUInt32LE(16000, 24);
    wav.writeUInt32LE(32000, 28);
    wav.writeUInt16LE(2, 32);
    wav.writeUInt16LE(16, 34);
    wav.write("data", 36);
    wav.writeUInt32LE(wav.length - 44, 40);
  }
  await page.exposeFunction("fixtureSpeech", async (bytes) => {
    transcriptions++;
    assert.ok(bytes.length > 0);
    if (!liveWav) return JSON.stringify([{ start: 0, text: "fixture speech" }]);
    const response = await fetch("http://127.0.0.1:4180/transcribe", {
      method: "POST",
      headers: {
        "Content-Type": "application/octet-stream",
        "X-WebTask-Audio": "pcm16",
      },
      body: Buffer.from(bytes),
    });
    assert.equal(response.status, 200);
    return response.text();
  });
  await page.addInitScript(() => {
    window.GM_xmlhttpRequest = (opts) => {
      if (opts.url !== "http://127.0.0.1:4180/transcribe")
        throw new Error("Unexpected request");
      window
        .fixtureSpeech(Array.from(new Uint8Array(opts.data)))
        .then(
          (responseText) => opts.onload({ status: 200, responseText }),
          opts.onerror,
        );
    };
  });
  await page.route("**/*", async (route) => {
    const url = route.request().url();
    if (url === "https://ipub.unipus.cn/sample.wav")
      return route.fulfill({ contentType: "audio/wav", body: wav });
    if (url === reader)
      return route.fulfill({
        contentType: "text/html; charset=utf-8",
        body:
          "<ul><li><span>Unit 1 Demo</span>" +
          link("first") +
          link("second") +
          "</li><li><span>Unit 2</span>" +
          link("other") +
          '</li></ul><iframe name="book" width="800" height="500" src="' +
          chapter("first") +
          '"></iframe>',
      });
    if (url.startsWith(base)) {
      visits.push(url.slice(base.length));
      return route.fulfill({
        contentType: "text/html; charset=utf-8",
        body: url.endsWith("first") ? first : second,
      });
    }
    return route.abort();
  });
  await page.addInitScript({
    content:
      "window.addEventListener('DOMContentLoaded', () => {" + script + "\n});",
  });
  await page.goto(reader);
  await page.getByRole("button", { name: "WebTask 助手", exact: true }).click();
  await page.getByRole("button", { name: "题目", exact: true }).click();
  async function scan() {
    await page.getByRole("button", { name: "提取本单元", exact: true }).click();
    await page.waitForFunction(
      () =>
        ![
          ...document
            .querySelector("#webtask-copilot-widget")
            .shadowRoot.querySelectorAll("button"),
        ].find((b) => b.textContent === "提取本单元").disabled,
    );
    const download = page.waitForEvent("download");
    await page
      .getByRole("button", { name: "下载练习题 .md", exact: true })
      .click();
    return readFile(await (await download).path(), "utf8");
  }
  const text = await scan();
  assert.match(text, /已读取 2\/2 个章节/);
  assert.match(text, /识别 6 组，读到题面 5 组，待补 1 组/);
  assert.match(text, /2\. Teachers[\s\S]*配对选项[\s\S]*B\. Edit copy/);
  assert.match(text, /1\. Which job\?[\s\S]*D\. Four/);
  assert.match(
    text,
    liveWav ? /one zero zero zero one/i : /\[0:00\] fixture speech/,
  );
  assert.equal(transcriptions, 1);
  assert.match(text, /The library opens at nine/);
  assert.match(text, /\(1\) ______/);
  assert.match(text, /待补：.*Read the diagram/);
  assert.match(
    text,
    /1\. Oral prompt 1\?[\s\S]*2\. Oral prompt 2\?[\s\S]*3\. Oral prompt 3\?/,
  );
  assert.deepEqual(visits, ["first", "second", "first"]);
  // Remove directory semantics. A new scan should describe the mounted chapter only.
  await page.locator("ul").evaluate((el) => el.remove());
  await page.evaluate(() => {
    window.originalSpeech = window.GM_xmlhttpRequest;
    window.GM_xmlhttpRequest = opts => opts.onerror();
  });
  const offline = await scan();
  assert.match(offline, /转写待补：请运行/);
  await page.evaluate(() => { window.GM_xmlhttpRequest = window.originalSpeech; });
  await page.getByRole("button", {name:"补转写已提取的录音"}).click();
  await page.getByText(/已将缓存录音的转写写入练习题/).waitFor();
  const repaired = page.waitForEvent("download");
  await page.getByRole("button", {name:"下载练习题 .md",exact:true}).click();
  const partial = await readFile(await (await repaired).path(), "utf8");
  assert.doesNotMatch(partial, /转写待补：请运行/);
  assert.match(partial, /\[0:\d{2}\]/);
  assert.match(partial, /当前章节已加载正文/);
  assert.doesNotMatch(partial, /Oral prompt/);
  assert.equal(visits.length, 3);
  const fixtureFrame = page.frames().find((f) => f.url() === chapter("first"));
  await fixtureFrame.evaluate(() => {
    document.body.innerHTML =
      "<h3>Listen to the passage and match the jobs with their descriptions.</h3><p>1. Editors</p><p>A. Teach classes</p><p>2. Teachers</p><p>B. Edit copy</p>";
  });
  await page.getByRole("button", { name: "提取本组", exact: true }).click();
  const picker = page.getByLabel("选择题目文档");
  await page.waitForFunction(
    () =>
      document
        .querySelector("#webtask-copilot-widget")
        .shadowRoot.querySelector('[aria-label="选择题目文档"]').value ===
      "本组",
  );
  const preview = page
    .locator("details", {
      has: page.getByText("预览题目 Markdown", { exact: true }),
    })
    .locator("pre");
  const groupMarkdown = await preview.innerText();
  assert.match(groupMarkdown, /2\. Teachers[\s\S]*A\. Teach classes/);
  await picker.selectOption("单元");
  assert.equal(await preview.textContent(), partial);
  await page.evaluate(() => {
    window.GM_getValue = (key, fallback) =>
      key === "deepseek-api-key" ? "fixture" : fallback;
    window.GM_xmlhttpRequest = (opts) => {
      if (opts.url.endsWith("/chat/completions")) {
        const req = JSON.parse(opts.data);
        (window.sentParts ||= []).push(req.messages[1].content);
        opts.onload({
          status: 200,
          responseText: JSON.stringify({
            choices: [
              {
                finish_reason: "stop",
                message: { content: "# 参考答案与解析\\n\\n1. 示例及解析" },
              },
            ],
          }),
        });
      } else
        window
          .fixtureSpeech(Array.from(new Uint8Array(opts.data)))
          .then(
            (responseText) => opts.onload({ status: 200, responseText }),
            opts.onerror,
          );
    };
  });
  await page
    .getByRole("button", { name: "发送至 DeepSeek 生成参考答案与解析" })
    .click();
  const answerFile = page.waitForEvent("download");
  await page.getByRole("button", { name: "下载参考答案与解析 .md" }).click();
  assert.match(
    await readFile(await (await answerFile).path(), "utf8"),
    /参考答案与解析/,
  );
  const sentParts = await page.evaluate(() => window.sentParts);
  assert.ok(sentParts.length > 1);
  assert.ok(sentParts.every(part => part.trim().length < partial.trim().length));
  assert.match(sentParts.join("\n"), /The library opens at nine/);
  await picker.selectOption("本组");
  assert.equal(
    await page.getByRole("button", { name: "下载参考答案与解析 .md" }).count(),
    0,
  );
  // A video that supplies neither a readable file nor a recordable player must offer tab sharing.
  const frame = page.frames().find((f) => f.url() === chapter("first"));
  await frame.evaluate(() => {
    document.body.innerHTML =
      "<h2>Task 1</h2><h3>Watch the video and fill in the blanks.</h3><video></video><p>It is (1) ______.</p>";
    document.querySelector("video").captureStream = undefined;
  });
  await page.evaluate(() => {
    navigator.mediaDevices.getDisplayMedia = async () => {
      throw new Error("测试取消共享");
    };
  });
  await page.getByRole("button", { name: "提取本单元", exact: true }).click();
  await page
    .getByRole("dialog", { name: "视频录音" })
    .getByRole("button", { name: "共享教材标签页声音" })
    .click();
  await page.waitForFunction(
    () =>
      ![
        ...document
          .querySelector("#webtask-copilot-widget")
          .shadowRoot.querySelectorAll("button"),
      ].find((b) => b.textContent === "提取本单元").disabled,
  );
  const output = page.waitForEvent("download");
  await page
    .getByRole("button", { name: "下载练习题 .md", exact: true })
    .click();
  assert.match(
    await readFile(await (await output).path(), "utf8"),
    /转写待补：测试取消共享/,
  );
  // Provide synthetic tab tracks in the isolated test browser. Keep native recording/decoding.
  const seconds = await page.evaluate(async (bytes) => {
    const context = new AudioContext();
    const buffer = await context.decodeAudioData(new Uint8Array(bytes).buffer);
    navigator.mediaDevices.getDisplayMedia = async () => {
      const canvas = document.createElement("canvas");
      const surface = canvas.captureStream(1).getVideoTracks()[0];
      surface.getSettings = () => ({ displaySurface: "browser" });
      const dest = context.createMediaStreamDestination();
      await context.resume();
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.connect(dest);
      source.start(context.currentTime + 0.25);
      return new MediaStream([surface, ...dest.stream.getAudioTracks()]);
    };
    return buffer.duration + 0.6;
  }, Array.from(wav));
  await frame.evaluate((seconds) => {
    const video = document.querySelector("video");
    Object.defineProperty(video, "duration", { value: seconds });
    video.play = async () => {
      setTimeout(() => video.dispatchEvent(new Event("ended")), seconds * 1000);
    };
  }, seconds);
  await page.getByRole("button", { name: "提取本单元", exact: true }).click();
  await page
    .getByRole("dialog", { name: "视频录音" })
    .getByRole("button", { name: "共享教材标签页声音" })
    .click();
  await page.waitForFunction(
    () =>
      ![
        ...document
          .querySelector("#webtask-copilot-widget")
          .shadowRoot.querySelectorAll("button"),
      ].find((b) => b.textContent === "提取本单元").disabled,
  );
  const recorded = page.waitForEvent("download");
  await page
    .getByRole("button", { name: "下载练习题 .md", exact: true })
    .click();
  const recordingText = await readFile(await (await recorded).path(), "utf8");
  assert.match(recordingText, /录音-1\.webm/);
  assert.match(
    recordingText,
    liveWav ? /one zero zero zero one/i : /fixture speech/,
  );
  await frame.evaluate(() => {
    document.body.innerHTML =
      '<aside style="width:240px"></aside><main></main>';
    const sidebar = document.querySelector("aside"),
      main = document.querySelector("main");
    const row = (name, level, root = sidebar) => {
      const el = document.createElement("div");
      el.style.paddingLeft = level * 18 + "px";
      el.textContent = name;
      root.append(el);
      return el;
    };
    const section = (name, count, level, root) => {
      const content =
          "<h2>" +
          name +
          "</h2>" +
          Array.from(
            { length: count },
            (_, i) =>
              "<h3>Task " +
              (i + 1) +
              "</h3><p>Listen to the passage and fill in the blanks.</p><p>" +
              name +
              " item " +
              (i + 1) +
              " is (1) ______.</p>",
          ).join("");
      main.insertAdjacentHTML("beforeend", content);
      for (let i = 1; i <= count; i++) {
        const el = row("Task " + i, level, root);
        el.onclick = () => {
          sidebar.querySelector(".active")?.classList.remove("active");
          el.classList.add("active");
          el.scrollIntoView({ block: "nearest" });
        };
        if (name === "Opening up" && i === 1) el.click();
      }
    };
    row("Unit 3 Cultural exchanges", 0);
    row("Unit 4 New careers", 0);
    row("Opening up", 1);
    section("Opening up", 4, 2, sidebar);
    const taking = row("Taking in", 1);
    taking.setAttribute("aria-expanded", "false");
    const nested = document.createElement("div");
    sidebar.append(nested);
    nested.hidden = true;
    taking.onclick = () => {
      taking.setAttribute("aria-expanded", "true");
      nested.hidden = false;
    };
    row("A glimpse of China", 2, nested);
    row("While you listen", 3, nested);
    section("While you listen", 3, 4, nested);
    const task = [...main.querySelectorAll("h3")].at(-1);
    task.nextElementSibling.remove();
    task.nextElementSibling.remove();
    nested.lastElementChild.addEventListener("click", () => {
      setTimeout(() => task.insertAdjacentHTML("afterend",
        "<p>Listen to the passage and decide whether the statements are true or false.</p><p>1. The train leaves at nine.</p><p>T F</p>"), 950);
    }, { once: true });
    row("Unit 5 Next unit", 0);
    row("Task 1", 1).onclick = () => {
      throw Error("Crossed Unit boundary");
    };
  });
  const nested = await scan();
  assert.match(nested, /Unit 4 New careers/);
  assert.match(nested, /7\/7/);
  assert.match(
    nested,
    /Taking in → A glimpse of China → While you listen → Task 3/,
  );
  assert.equal((nested.match(/The train leaves at nine/g) || []).length, 1);
  assert.doesNotMatch(nested, /Unit 5/);
  assert.equal(await frame.locator(".active").innerText(), "Task 1");
  // Two different units are mounted in the menu and three exercises share
  // one reader document. Only the outer courseware route identifies the unit.
  await page.evaluate(() => { window.location.hash = "/courseware/u7/start"; });
  await frame.evaluate(() => {
    const row = (label, children = "") => '<li role="menuitem"><button>' + label +
      '</button>' + (children && '<ul role="menu">' + children + '</ul>') + '</li>';
    document.body.innerHTML = '<ul role="menu">' + row("Unit 4 Another unit", row("Do not visit")) +
      row("Unit 7 Future work", row("Field notes", row("Exercise A")) +
        row("Case study", row("Exercise A") + row("Reflection"))) + '</ul><main>' +
      '<h2>Field notes</h2><h3>Exercise A</h3><article id="one==example"><p>Evaluate the choices.</p>' +
      '<p>1. Which job?</p><p>A. Pilot</p><p>B. Nurse</p><p>C. Chef</p><p>D. Coach</p></article>' +
      '<h2>Case study</h2><h3>Exercise A</h3><article id="two==example"><p>Restore the missing data.</p>' +
      '<p>The role is (1)<input> in this example.</p></article><h3>Reflection</h3>' +
      '<article id="three==example"><p>Describe a career that interests you.</p><p>Include two reasons.</p></article></main>';
  });
  const dynamic = await scan();
  assert.match(dynamic, /3\/3/);
  assert.match(dynamic, /Field notes → Exercise A[\s\S]*D\. Coach/);
  assert.match(dynamic, /Case study → Exercise A[\s\S]*\(1\) ______/);
  assert.equal((dynamic.match(/Include two reasons/g) || []).length, 1);
  assert.doesNotMatch(dynamic, /Do not visit/);
  await frame.locator('article').first().click();
  await page.getByRole("button", {name:"提取本组", exact:true}).click();
  await page.waitForFunction(() => document.querySelector("#webtask-copilot-widget").shadowRoot.querySelector('[aria-label="选择题目文档"]').value === "本组");
  const single = await page.locator("pre").first().textContent();
  assert.match(single, /Which job/);
  assert.doesNotMatch(single, /two reasons|missing data/);
  await frame.evaluate(() => {
    document.body.innerHTML = '<h2>Task</h2><h3>Watch the video and fill in the blanks.</h3><p>Video clue (1) ______.</p>';
  });
  await page.getByRole("button",{name:"提取本单元",exact:true}).click();
  await page.getByRole("dialog",{name:"视频录音"}).getByRole("button",{name:"跳过这段录音"}).click();
  await page.waitForFunction(() => !Array.from(document.querySelector("#webtask-copilot-widget").shadowRoot.querySelectorAll("button")).find(b=>b.textContent==="提取本单元").disabled);
  if (process.env.WEBTASK_WORKBOOK) {
    const workbook = await readFile(process.env.WEBTASK_WORKBOOK, "utf8");
    const sectionCount = (workbook.match(/^## /gm) || []).length;
    await page.locator('input[type=file]').first().setInputFiles(process.env.WEBTASK_WORKBOOK);
    await page.waitForFunction(() => document.querySelector("#webtask-copilot-widget").shadowRoot.querySelector('[aria-label="选择题目文档"]').value === "导入");
    await page.evaluate(() => {
      window.GM_getValue = () => "local-test";
      let request = 0;
      window.GM_xmlhttpRequest = opts => {
        if (++request === 2) opts.onerror({status:429});
        else opts.onload({status:200,responseText:JSON.stringify({choices:[{finish_reason:"stop",message:{content:"模拟解析 " + request}}]})});
      };
    });
    const pop = page.waitForEvent("popup");
    await page.getByRole("button",{name:"在独立小窗查看答案"}).click();
    const reader = await pop;
    const generate = page.getByRole("button",{name:"发送至 DeepSeek 生成参考答案与解析"});
    await generate.click();
    await reader.getByRole("status").filter({hasText:"本节继续"}).waitFor();
    await generate.click();
    await reader.getByRole("status").filter({hasText:"已生成 " + sectionCount + "/" + sectionCount}).waitFor();
    const output = await reader.locator("main").innerText();
    assert.equal(await reader.locator("main h2").count(), sectionCount);
    assert.match(output,/模拟解析 1\b/);
    if (sectionCount === 19) assert.match(output,/模拟解析 18\b/);
    if (sectionCount === 17) assert.match(output,/本节为学习目标，无练习题/);
    await reader.close();
    console.log("真实单元文件：导入、分节合并、小窗更新、失败后从本节继续（模拟 API）通过。");
  }
  console.log("跨单元结构回归通过：新栏目名、重复 Exercise、选择、填空、原文保留和点击题块定位。");
  console.log(
    "嵌套目录通过：4 + 3 个 Task，自动展开、跨小节重号、单元边界、恢复入口。",
  );
  console.log(
    "Edge 通过：目录去噪、配对和问卷、跨章、口语翻页、音频转写、模拟标签页共享录制转写与取消恢复。",
  );
} finally {
  await browser.close();
}
