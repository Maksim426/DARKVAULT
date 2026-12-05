import test from "node:test";
import assert from "node:assert/strict";
import tgWorker, { splitMessage as tgSplit } from "../workers/telegram/worker.js";
import vkWorker, { splitMessage as vkSplit } from "../workers/vk/worker.js";

function createMemoryKv() {
  const map = new Map();
  return {
    _map: map,
    async get(key) {
      const entry = map.get(key);
      return entry ? entry.value : null;
    },
    async put(key, value, opts = {}) {
      map.set(key, { value, expirationTtl: opts.expirationTtl || null });
    },
    async delete(key) {
      map.delete(key);
    },
  };
}

function makeCtx() {
  const pending = [];
  return {
    waitUntil(p) {
      pending.push(p);
    },
    async flush() {
      await Promise.all(pending);
      pending.length = 0;
    },
  };
}

function withMockedFetch(handler, fn) {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = handler;
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      globalThis.fetch = originalFetch;
    });
}

test("splitMessage breaks long responses within platform limits cleanly", () => {
  const longText = Array.from({ length: 100 }, (_, i) => `Строка ${i + 1}: монохромное подземелье DARKVAULT.`).join("\n");
  const tgChunks = tgSplit(longText, 300);
  assert.ok(tgChunks.length > 5);
  for (const c of tgChunks) {
    assert.ok(c.length <= 300);
  }

  const vkChunks = vkSplit(longText, 400);
  assert.ok(vkChunks.length > 4);
  for (const c of vkChunks) {
    assert.ok(c.length <= 400);
  }
});

test("Telegram Worker verifies WEBHOOK_SECRET, serves menus, handles KV feedback with attachments, and replies via Gemini or fallback", async () => {
  const kv = createMemoryKv();
  const baseEnv = {
    BOT_TOKEN: "tg-test-token",
    ADMIN_ID: "90001",
    WEBHOOK_SECRET: "tg-secret-xyz",
    BOT_KV: kv,
  };

  // 1. GET health endpoint hides secrets
  const healthRes = await tgWorker.fetch(new Request("https://example.workers.dev/", { method: "GET" }), baseEnv, makeCtx());
  assert.equal(healthRes.status, 200);
  const healthJson = await healthRes.json();
  assert.equal(healthJson.ok, true);
  assert.equal(healthJson.kvEnabled, true);
  assert.equal(healthJson.geminiEnabled, false);
  assert.equal("BOT_TOKEN" in healthJson, false);

  // 2. Reject invalid secret token
  const unauthRes = await tgWorker.fetch(
    new Request("https://example.workers.dev/", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Telegram-Bot-Api-Secret-Token": "wrong" },
      body: JSON.stringify({ update_id: 1 }),
    }),
    baseEnv,
    makeCtx()
  );
  assert.equal(unauthRes.status, 401);

  const apiCalls = [];
  await withMockedFetch(
    async (url, init = {}) => {
      const urlStr = String(url);
      if (urlStr.startsWith("https://api.telegram.org/")) {
        const method = urlStr.split("/").pop();
        apiCalls.push({ url: urlStr, method, body: JSON.parse(init.body || "{}") });
        return new Response(JSON.stringify({ ok: true, result: {} }), { status: 200 });
      }
      if (urlStr.startsWith("https://generativelanguage.googleapis.com/")) {
        apiCalls.push({ url: urlStr, method: "gemini", headers: init.headers, body: JSON.parse(init.body || "{}") });
        return new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: "В DARKVAULT 22 героя и 123 артефакта." }] } }],
          }),
          { status: 200 }
        );
      }
      throw new Error(`Unexpected fetch URL: ${urlStr}`);
    },
    async () => {
      // 3. /start sends main menu
      const ctx1 = makeCtx();
      const startRes = await tgWorker.fetch(
        new Request("https://example.workers.dev/", {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Telegram-Bot-Api-Secret-Token": "tg-secret-xyz" },
          body: JSON.stringify({
            update_id: 10,
            message: { message_id: 1, chat: { id: 555 }, from: { id: 555, first_name: "Maksim" }, text: "/start" },
          }),
        }),
        baseEnv,
        ctx1
      );
      assert.equal(startRes.status, 200);
      await ctx1.flush();
      assert.equal(apiCalls.at(-1).method, "sendMessage");
      assert.ok(apiCalls.at(-1).body.text.includes("DARKVAULT"));
      assert.equal(apiCalls.at(-1).body.reply_markup.keyboard[0][0].text, "Скачать и запуск");

      // 4. Callback button "Скачать и запуск" shows Android/Windows/Linux & hotkeys
      const ctx2 = makeCtx();
      await tgWorker.fetch(
        new Request("https://example.workers.dev/", {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Telegram-Bot-Api-Secret-Token": "tg-secret-xyz" },
          body: JSON.stringify({
            update_id: 11,
            callback_query: { id: "cq1", from: { id: 555, first_name: "Maksim" }, message: { chat: { id: 555 } }, data: "menu:download" },
          }),
        }),
        baseEnv,
        ctx2
      );
      await ctx2.flush();
      assert.ok(apiCalls.some((c) => c.method === "answerCallbackQuery"));
      const dlText = apiCalls.at(-1).body.text;
      assert.ok(dlText.includes("DarkVault.apk"));
      assert.ok(dlText.includes("DarkVault.exe"));
      assert.ok(dlText.includes("SmartScreen"));
      assert.ok(dlText.includes("chmod +x ./DarkVault"));
      assert.ok(dlText.includes("Alt+Enter"));

      // 5. "О проекте" includes key game metrics
      const ctxAbout = makeCtx();
      await tgWorker.fetch(
        new Request("https://example.workers.dev/", {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Telegram-Bot-Api-Secret-Token": "tg-secret-xyz" },
          body: JSON.stringify({
            update_id: 12,
            message: { message_id: 2, chat: { id: 555 }, from: { id: 555 }, text: "О проекте" },
          }),
        }),
        baseEnv,
        ctxAbout
      );
      await ctxAbout.flush();
      assert.ok(apiCalls.at(-1).body.text.includes("22 героя"));
      assert.ok(apiCalls.at(-1).body.text.includes("123 артефакта"));
      assert.ok(apiCalls.at(-1).body.text.includes("66 боссов"));

      // 6. Enter "Баг или идея" -> cancel with /cancel
      const ctxBug1 = makeCtx();
      await tgWorker.fetch(
        new Request("https://example.workers.dev/", {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Telegram-Bot-Api-Secret-Token": "tg-secret-xyz" },
          body: JSON.stringify({
            update_id: 13,
            message: { message_id: 3, chat: { id: 555 }, from: { id: 555 }, text: "Баг или идея" },
          }),
        }),
        baseEnv,
        ctxBug1
      );
      await ctxBug1.flush();
      assert.ok(kv._map.get("tg:state:555"));
      assert.equal(kv._map.get("tg:state:555").expirationTtl, 1800);

      const ctxCancel = makeCtx();
      await tgWorker.fetch(
        new Request("https://example.workers.dev/", {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Telegram-Bot-Api-Secret-Token": "tg-secret-xyz" },
          body: JSON.stringify({
            update_id: 14,
            message: { message_id: 4, chat: { id: 555 }, from: { id: 555 }, text: "/cancel" },
          }),
        }),
        baseEnv,
        ctxCancel
      );
      await ctxCancel.flush();
      assert.equal(kv._map.has("tg:state:555"), false);

      // 7. Re-enter "Баг или идея" -> submit bug with photo attachment
      const ctxBug2 = makeCtx();
      await tgWorker.fetch(
        new Request("https://example.workers.dev/", {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Telegram-Bot-Api-Secret-Token": "tg-secret-xyz" },
          body: JSON.stringify({
            update_id: 15,
            message: { message_id: 5, chat: { id: 555 }, from: { id: 555 }, text: "Баг или идея" },
          }),
        }),
        baseEnv,
        ctxBug2
      );
      await ctxBug2.flush();

      const ctxSubmit = makeCtx();
      await tgWorker.fetch(
        new Request("https://example.workers.dev/", {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Telegram-Bot-Api-Secret-Token": "tg-secret-xyz" },
          body: JSON.stringify({
            update_id: 16,
            message: {
              message_id: 6,
              chat: { id: 555 },
              from: { id: 555, first_name: "Alice", username: "alice_dv" },
              caption: "На Windows вылетает на 4 этаже",
              photo: [{ file_id: "p1" }],
            },
          }),
        }),
        baseEnv,
        ctxSubmit
      );
      await ctxSubmit.flush();
      assert.equal(kv._map.has("tg:state:555"), false);
      const adminMsg = apiCalls.find((c) => c.method === "sendMessage" && String(c.body.chat_id) === "90001");
      assert.ok(adminMsg);
      assert.ok(adminMsg.body.text.includes("Windows"));
      assert.ok(adminMsg.body.text.includes("Вложений: 1"));
      assert.ok(apiCalls.some((c) => c.method === "copyMessage" && String(c.body.chat_id) === "90001"));

      // 8. Free-text without GEMINI_API_KEY directs politely to menu
      const ctxNoAi = makeCtx();
      await tgWorker.fetch(
        new Request("https://example.workers.dev/", {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Telegram-Bot-Api-Secret-Token": "tg-secret-xyz" },
          body: JSON.stringify({
            update_id: 17,
            message: { message_id: 7, chat: { id: 555 }, from: { id: 555 }, text: "Сколько героев в игре?" },
          }),
        }),
        baseEnv,
        ctxNoAi
      );
      await ctxNoAi.flush();
      assert.ok(apiCalls.at(-1).body.text.includes("Баг или идея"));

      // 9. Free-text WITH GEMINI_API_KEY queries Gemini REST API
      const aiEnv = { ...baseEnv, GEMINI_API_KEY: "gem-test-key" };
      const ctxWithAi = makeCtx();
      await tgWorker.fetch(
        new Request("https://example.workers.dev/", {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Telegram-Bot-Api-Secret-Token": "tg-secret-xyz" },
          body: JSON.stringify({
            update_id: 18,
            message: { message_id: 8, chat: { id: 555 }, from: { id: 555 }, text: "Сколько героев в DARKVAULT?" },
          }),
        }),
        aiEnv,
        ctxWithAi
      );
      await ctxWithAi.flush();
      assert.ok(apiCalls.some((c) => c.method === "gemini" && c.url.includes("gemini-4-hydrogen")));
      assert.ok(apiCalls.at(-1).body.text.includes("22 героя"));
    }
  );
});

test("VK Worker handles confirmation, secret validation, message_new feedback with attachments, Gemini, long-message split, and 'ok' fallback", async () => {
  const kv = createMemoryKv();
  const vkEnv = {
    VK_GROUP_TOKEN: "vk-token-test",
    VK_GROUP_ID: "243946710",
    VK_CONFIRMATION: "0375280e",
    VK_SECRET: "vk-sec-123",
    ADMIN_VK_ID: "886852151",
    BOT_KV: kv,
  };

  // 1. confirmation returns exact VK_CONFIRMATION with HTTP 200
  const confirmRes = await vkWorker.fetch(
    new Request("https://example.workers.dev/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "confirmation", group_id: 243946710, secret: "vk-sec-123" }),
    }),
    vkEnv,
    makeCtx()
  );
  assert.equal(confirmRes.status, 200);
  assert.equal(await confirmRes.text(), "0375280e");

  // 2. Wrong secret on message_new returns 403
  const badSecretRes = await vkWorker.fetch(
    new Request("https://example.workers.dev/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "message_new", secret: "wrong", object: {} }),
    }),
    vkEnv,
    makeCtx()
  );
  assert.equal(badSecretRes.status, 403);

  // 3. Other event types return "ok" with 200
  const otherRes = await vkWorker.fetch(
    new Request("https://example.workers.dev/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "group_join", group_id: 243946710, secret: "vk-sec-123", object: { user_id: 123 } }),
    }),
    vkEnv,
    makeCtx()
  );
  assert.equal(otherRes.status, 200);
  assert.equal(await otherRes.text(), "ok");

  const vkCalls = [];
  await withMockedFetch(
    async (url, init = {}) => {
      const urlStr = String(url);
      if (urlStr.startsWith("https://api.vk.com/method/")) {
        const method = urlStr.split("/").pop();
        const params = Object.fromEntries(new URLSearchParams(init.body || "").entries());
        vkCalls.push({ method, params });
        if (method === "users.get") {
          return new Response(JSON.stringify({ response: [{ id: 12345, first_name: "Иван", last_name: "Игрок" }] }), { status: 200 });
        }
        return new Response(JSON.stringify({ response: 1 }), { status: 200 });
      }
      if (urlStr.startsWith("https://generativelanguage.googleapis.com/")) {
        // Return a super long text (>4500 chars) to test VK message splitting
        const hugeReply = Array.from({ length: 120 }, (_, i) => `Факт #${i + 1}: монохромный нуар-рогалик DARKVAULT.`).join(" ");
        return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: hugeReply }] } }] }), { status: 200 });
      }
      throw new Error(`Unexpected URL: ${urlStr}`);
    },
    async () => {
      // 4. "Начать" -> main menu & keyboard
      const ctx1 = makeCtx();
      const res1 = await vkWorker.fetch(
        new Request("https://example.workers.dev/", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            type: "message_new",
            event_id: "evt_1",
            secret: "vk-sec-123",
            object: { message: { peer_id: 12345, from_id: 12345, text: "Начать" } },
          }),
        }),
        vkEnv,
        ctx1
      );
      assert.equal(await res1.text(), "ok");
      await ctx1.flush();
      const send1 = vkCalls.find((c) => c.method === "messages.send");
      assert.ok(send1.params.message.includes("Привет, Иван!"));
      assert.ok(send1.params.keyboard.includes("Скачать и запуск"));

      // 5. "Сайт и моды" shows official links
      const ctxSite = makeCtx();
      await vkWorker.fetch(
        new Request("https://example.workers.dev/", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            type: "message_new",
            event_id: "evt_2",
            secret: "vk-sec-123",
            object: { message: { peer_id: 12345, from_id: 12345, text: "Сайт и моды" } },
          }),
        }),
        vkEnv,
        ctxSite
      );
      await ctxSite.flush();
      const siteMsg = vkCalls.at(-1).params.message;
      assert.ok(siteMsg.includes("https://darkvault-1.ai.studio/"));
      assert.ok(siteMsg.includes("https://github.com/Maksim426/DARKVAULT-GAME"));
      assert.ok(siteMsg.includes("https://vk.com/club243946710"));

      // 6. "Баг или идея" -> feedback with 2 attachments forwarded to ADMIN_VK_ID (886852151)
      const ctxBug = makeCtx();
      await vkWorker.fetch(
        new Request("https://example.workers.dev/", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            type: "message_new",
            event_id: "evt_3",
            secret: "vk-sec-123",
            object: { message: { peer_id: 12345, from_id: 12345, text: "Баг или идея" } },
          }),
        }),
        vkEnv,
        ctxBug
      );
      await ctxBug.flush();
      assert.ok(kv._map.get("vk:state:12345"));

      const ctxFeedback = makeCtx();
      await vkWorker.fetch(
        new Request("https://example.workers.dev/", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            type: "message_new",
            event_id: "evt_4",
            secret: "vk-sec-123",
            object: {
              message: {
                peer_id: 12345,
                from_id: 12345,
                text: "Идея для Android управления",
                attachments: [
                  { type: "photo", photo: { owner_id: 12345, id: 99 } },
                  { type: "doc", doc: { owner_id: 12345, id: 100 } },
                ],
              },
            },
          }),
        }),
        vkEnv,
        ctxFeedback
      );
      await ctxFeedback.flush();
      assert.equal(kv._map.has("vk:state:12345"), false);
      const adminForward = vkCalls.find((c) => c.method === "messages.send" && c.params.peer_id === "886852151");
      assert.ok(adminForward);
      assert.ok(adminForward.params.message.includes("Android"));
      assert.ok(adminForward.params.message.includes("Вложений: 2"));
      assert.equal(adminForward.params.attachment, "photo12345_99,doc12345_100");

      // 7. Gemini response > 3800 chars splits into multiple messages.send calls
      const beforeCount = vkCalls.length;
      const ctxAi = makeCtx();
      await vkWorker.fetch(
        new Request("https://example.workers.dev/", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            type: "message_new",
            event_id: "evt_5",
            secret: "vk-sec-123",
            object: { message: { peer_id: 12345, from_id: 12345, text: "Расскажи о мире игры" } },
          }),
        }),
        { ...vkEnv, GEMINI_API_KEY: "gem-vk-key" },
        ctxAi
      );
      await ctxAi.flush();
      const aiMsgs = vkCalls.slice(beforeCount).filter((c) => c.method === "messages.send" && c.params.peer_id === "12345");
      assert.ok(aiMsgs.length >= 2, `Expected >=2 split messages, got ${aiMsgs.length}`);
      assert.ok(aiMsgs.every((m) => m.params.message.length <= 3800));
    }
  );
});

test("Telegram Worker handles /api/publish-update, long caption split (>1024), and admin /post with screenshots", async () => {
  const kv = createMemoryKv();
  kv.list = async ({ prefix = "" } = {}) => ({
    keys: Array.from(kv._map.keys())
      .filter((name) => name.startsWith(prefix))
      .map((name) => ({ name })),
    list_complete: true,
  });

  const env = {
    TELEGRAM_BOT_TOKEN: "123456:tg-bot-token",
    TELEGRAM_BOT_USERNAME: "darkvault_assistant_bot",
    TELEGRAM_ADMIN_ID: "7119488676",
    TELEGRAM_CHANNEL_ID: "@darkvault_game",
    TELEGRAM_GROUP_ID: "-100999888777",
    TELEGRAM_UPDATES_TOPIC_ID: "42",
    WEBHOOK_SECRET: "super-webhook-sec",
    GEMINI_API_KEY: "gem-key",
    BOT_KV: kv,
  };

  // 1. Unauthorized /api/publish-update returns 401
  const badAuth = await tgWorker.fetch(
    new Request("https://example.workers.dev/api/publish-update", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Webhook-Secret": "wrong" },
      body: JSON.stringify({ version: "1.5.0", changes: ["Fix"] }),
    }),
    env,
    makeCtx()
  );
  assert.equal(badAuth.status, 401);

  // 2. SSRF URL rejected
  const badUrl = await tgWorker.fetch(
    new Request("https://example.workers.dev/api/publish-update", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Webhook-Secret": "super-webhook-sec" },
      body: JSON.stringify({
        version: "1.5.0",
        changes: ["Fix"],
        screenshots: ["https://169.254.169.254/latest/meta-data/"],
      }),
    }),
    env,
    makeCtx()
  );
  assert.equal(badUrl.status, 400);

  const tgCalls = [];
  let aiTextMode = "short";

  await withMockedFetch(
    async (url, init = {}) => {
      const urlStr = String(url);
      if (urlStr.startsWith("https://generativelanguage.googleapis.com/")) {
        const text =
          aiTextMode === "long"
            ? "🕯 Большое обновление DARKVAULT!\n\n" + "Новые враги, артефакты и улучшения фонаря. ".repeat(35)
            : "🕯 Тьма сгущается! Вышла версия 1.5.0:\n• Улучшен свет фонаря\n• Добавлен новый босс";
        return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text }] } }] }), { status: 200 });
      }
      if (urlStr.startsWith("https://api.telegram.org/")) {
        const method = urlStr.split("/").pop();
        tgCalls.push({ method, body: JSON.parse(init.body || "{}") });
        return new Response(JSON.stringify({ ok: true, result: { message_id: 100 } }), { status: 200 });
      }
      throw new Error(`Unexpected URL: ${urlStr}`);
    },
    async () => {
      // 3. /api/publish-update with 2 screenshots and short caption -> sendMediaGroup to channel & topic 42
      const pubRes = await tgWorker.fetch(
        new Request("https://example.workers.dev/api/publish-update", {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Webhook-Secret": "super-webhook-sec" },
          body: JSON.stringify({
            version: "1.5.0",
            commits: [{ hash: "abc1234", subject: "Улучшен свет фонаря" }],
            screenshots: [
              "https://example.com/screen1.png",
              "https://example.com/screen2.png",
            ],
          }),
        }),
        env,
        makeCtx()
      );
      assert.equal(pubRes.status, 200);
      const pubJson = await pubRes.json();
      assert.equal(pubJson.ok, true);
      assert.equal(pubJson.usedGemini, true);
      assert.ok(pubJson.text.includes("https://maksim426.itch.io/darkvault-game"));
      assert.ok(pubJson.text.includes("https://github.com/Maksim426/DARKVAULT-GAME/releases/latest"));
      assert.ok(pubJson.text.includes("https://darkvault-1.ai.studio/"));
      assert.equal(pubJson.targets.channel.mode, "sendMediaGroup");
      assert.equal(pubJson.targets.groupTopic.mode, "sendMediaGroup");
      assert.equal(pubJson.targets.groupTopic.topicId, 42);

      const channelCall = tgCalls.find((c) => c.method === "sendMediaGroup" && c.body.chat_id === "@darkvault_game");
      const groupCall = tgCalls.find((c) => c.method === "sendMediaGroup" && c.body.chat_id === "-100999888777");
      assert.ok(channelCall);
      assert.ok(groupCall);
      assert.equal(channelCall.body.message_thread_id, undefined);
      assert.equal(groupCall.body.message_thread_id, 42);

      // 4. Long post (>1024 chars) -> sendMediaGroup then sendMessage with disable_web_page_preview: true
      tgCalls.length = 0;
      aiTextMode = "long";
      const longRes = await tgWorker.fetch(
        new Request("https://example.workers.dev/api/publish-update", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: "Bearer super-webhook-sec" },
          body: JSON.stringify({
            version: "1.6.0",
            changes: ["Большой патч"],
            screenshots: [
              "https://example.com/a.png",
              "https://example.com/b.png",
            ],
          }),
        }),
        env,
        makeCtx()
      );
      assert.equal(longRes.status, 200);
      const longJson = await longRes.json();
      assert.equal(longJson.targets.channel.mode, "sendMediaGroup+sendMessage");
      assert.equal(longJson.targets.groupTopic.mode, "sendMediaGroup+sendMessage");
      const groupTextMsg = tgCalls.find((c) => c.method === "sendMessage" && c.body.chat_id === "-100999888777");
      assert.ok(groupTextMsg);
      assert.equal(groupTextMsg.body.message_thread_id, 42);
      assert.equal(groupTextMsg.body.disable_web_page_preview, true);

      // 5. Admin /post in DM with 2 album photos + text -> publish_ai callback
      tgCalls.length = 0;
      aiTextMode = "short";
      const ctxStartPost = makeCtx();
      await tgWorker.fetch(
        new Request("https://example.workers.dev/", {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Telegram-Bot-Api-Secret-Token": "super-webhook-sec" },
          body: JSON.stringify({
            update_id: 2001,
            message: {
              message_id: 10,
              chat: { id: 7119488676, type: "private" },
              from: { id: 7119488676, first_name: "Maksim" },
              text: "/post Исправлен звук шагов и баланс 3 этажа",
            },
          }),
        }),
        env,
        ctxStartPost
      );
      await ctxStartPost.flush();

      for (const [idx, uid] of ["u1", "u2"].entries()) {
        const ctxPhoto = makeCtx();
        await tgWorker.fetch(
          new Request("https://example.workers.dev/", {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-Telegram-Bot-Api-Secret-Token": "super-webhook-sec" },
            body: JSON.stringify({
              update_id: 2002 + idx,
              message: {
                message_id: 11 + idx,
                media_group_id: "mg_1",
                chat: { id: 7119488676, type: "private" },
                from: { id: 7119488676, first_name: "Maksim" },
                photo: [{ file_id: `AgACAgIAAxk_${uid}_123456`, file_unique_id: uid }],
              },
            }),
          }),
          env,
          ctxPhoto
        );
        await ctxPhoto.flush();
      }

      const beforePub = tgCalls.length;
      const ctxPubCb = makeCtx();
      await tgWorker.fetch(
        new Request("https://example.workers.dev/", {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Telegram-Bot-Api-Secret-Token": "super-webhook-sec" },
          body: JSON.stringify({
            update_id: 2004,
            callback_query: {
              id: "cb_pub_1",
              from: { id: 7119488676, first_name: "Maksim" },
              message: { chat: { id: 7119488676, type: "private" } },
              data: "post:publish_ai",
            },
          }),
        }),
        env,
        ctxPubCb
      );
      await ctxPubCb.flush();
      const postSlice = tgCalls.slice(beforePub);
      assert.ok(postSlice.some((c) => c.method === "sendMediaGroup" && c.body.chat_id === "@darkvault_game"));
      assert.ok(
        postSlice.some(
          (c) => c.method === "sendMediaGroup" && c.body.chat_id === "-100999888777" && c.body.message_thread_id === 42
        )
      );
    }
  );
});

test("Telegram Worker manages Supergroup Topics (Iris moderation, KV warns/reputation/profile, RP, /topic_id, and AI mentions)", async () => {
  const kv = createMemoryKv();
  const env = {
    TELEGRAM_BOT_TOKEN: "123456:tg-bot-token",
    TELEGRAM_BOT_USERNAME: "darkvault_assistant_bot",
    TELEGRAM_ADMIN_ID: "7119488676",
    WEBHOOK_SECRET: "sec-topic",
    GEMINI_API_KEY: "gem-topic",
    BOT_KV: kv,
  };

  const calls = [];
  const groupId = -100555666777;
  const topicId = 77;

  await withMockedFetch(
    async (url, init = {}) => {
      const urlStr = String(url);
      if (urlStr.startsWith("https://api.telegram.org/")) {
        const method = urlStr.split("/").pop();
        const body = JSON.parse(init.body || "{}");
        calls.push({ method, body });
        if (method === "getChatMember") {
          const uid = String(body.user_id);
          if (uid === "2001") {
            return new Response(JSON.stringify({ ok: true, result: { status: "administrator" } }), { status: 200 });
          }
          return new Response(JSON.stringify({ ok: true, result: { status: "member" } }), { status: 200 });
        }
        return new Response(JSON.stringify({ ok: true, result: { message_id: 900 } }), { status: 200 });
      }
      if (urlStr.startsWith("https://generativelanguage.googleapis.com/")) {
        return new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [{ text: "Чтобы установить на Android: скачайте DarkVault.apk и разрешите неизвестные источники." }],
                },
              },
            ],
          }),
          { status: 200 }
        );
      }
      throw new Error(`Unexpected URL: ${urlStr}`);
    },
    async () => {
      const sendGroupUpdate = async (update) => {
        const ctx = makeCtx();
        await tgWorker.fetch(
          new Request("https://example.workers.dev/", {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-Telegram-Bot-Api-Secret-Token": "sec-topic" },
            body: JSON.stringify(update),
          }),
          env,
          ctx
        );
        await ctx.flush();
      };

      // 1. Welcome new member in topic 77
      await sendGroupUpdate({
        update_id: 3001,
        message: {
          message_id: 101,
          message_thread_id: topicId,
          is_topic_message: true,
          chat: { id: groupId, type: "supergroup", is_forum: true },
          from: { id: 3001, first_name: "Новичок", username: "newbie" },
          new_chat_members: [{ id: 3001, first_name: "Новичок", username: "newbie", is_bot: false }],
        },
      });
      assert.equal(calls.at(-1).method, "sendMessage");
      assert.equal(calls.at(-1).body.message_thread_id, topicId);
      assert.ok(calls.at(-1).body.text.includes("DARKVAULT"));

      // 2. Non-admin cannot use /topic_id or мут
      await sendGroupUpdate({
        update_id: 3002,
        message: {
          message_id: 102,
          message_thread_id: topicId,
          is_topic_message: true,
          chat: { id: groupId, type: "supergroup", is_forum: true },
          from: { id: 3001, first_name: "Новичок", username: "newbie" },
          // Telegram topic root reply_to_message must be ignored as explicit reply!
          reply_to_message: { message_id: topicId, forum_topic_created: { name: "Общение" }, from: { id: 7119488676 } },
          text: "/topic_id",
        },
      });
      assert.equal(calls.at(-1).body.message_thread_id, topicId);
      assert.ok(calls.at(-1).body.text.includes("только администраторам"));

      // 3. Group admin calls /topic_id -> gets chat_id and message_thread_id
      await sendGroupUpdate({
        update_id: 3003,
        message: {
          message_id: 103,
          message_thread_id: topicId,
          is_topic_message: true,
          chat: { id: groupId, type: "supergroup", is_forum: true },
          from: { id: 2001, first_name: "Модер", username: "mod_dv" },
          reply_to_message: { message_id: topicId, forum_topic_created: { name: "Обновления" }, from: { id: 7119488676 } },
          text: "/topic_id",
        },
      });
      assert.equal(calls.at(-1).body.message_thread_id, topicId);
      assert.ok(calls.at(-1).body.text.includes(String(groupId)));
      assert.ok(calls.at(-1).body.text.includes(String(topicId)));

      // 4. Regular member sends message -> tracked in KV & triggers reputation via "+"
      await sendGroupUpdate({
        update_id: 3004,
        message: {
          message_id: 104,
          message_thread_id: topicId,
          is_topic_message: true,
          chat: { id: groupId, type: "supergroup", is_forum: true },
          from: { id: 3002, first_name: "Артём", username: "artem" },
          text: "Помог с боссом!",
        },
      });

      await sendGroupUpdate({
        update_id: 3005,
        message: {
          message_id: 105,
          message_thread_id: topicId,
          is_topic_message: true,
          chat: { id: groupId, type: "supergroup", is_forum: true },
          from: { id: 3001, first_name: "Новичок", username: "newbie" },
          reply_to_message: { message_id: 104, from: { id: 3002, first_name: "Артём", username: "artem" } },
          text: "+",
        },
      });
      assert.equal(calls.at(-1).body.message_thread_id, topicId);
      assert.ok(calls.at(-1).body.text.includes("+1"));

      // Second "+" immediately hits anti-abuse cooldown
      await sendGroupUpdate({
        update_id: 3006,
        message: {
          message_id: 106,
          message_thread_id: topicId,
          is_topic_message: true,
          chat: { id: groupId, type: "supergroup", is_forum: true },
          from: { id: 3001, first_name: "Новичок", username: "newbie" },
          reply_to_message: { message_id: 104, from: { id: 3002, first_name: "Артём", username: "artem" } },
          text: "спасибо",
        },
      });
      assert.ok(calls.at(-1).body.text.includes("5 минут"));

      // 5. Profile & Rules & RP reaction
      await sendGroupUpdate({
        update_id: 3007,
        message: {
          message_id: 107,
          message_thread_id: topicId,
          is_topic_message: true,
          chat: { id: groupId, type: "supergroup", is_forum: true },
          from: { id: 3002, first_name: "Артём", username: "artem" },
          text: "кто я",
        },
      });
      assert.equal(calls.at(-1).body.message_thread_id, topicId);
      assert.ok(calls.at(-1).body.text.includes("Репутация: 1"));

      await sendGroupUpdate({
        update_id: 3008,
        message: {
          message_id: 108,
          message_thread_id: topicId,
          is_topic_message: true,
          chat: { id: groupId, type: "supergroup", is_forum: true },
          from: { id: 3001, first_name: "Новичок", username: "newbie" },
          reply_to_message: { message_id: 104, from: { id: 3002, first_name: "Артём", username: "artem" } },
          text: "пожать руку",
        },
      });
      assert.ok(calls.at(-1).body.text.includes("пожал(а) руку Артём"));

      // 6. Iris mute by @username: "мут @newbie 10м флуд" -> restrictChatMember
      const beforeMod = calls.length;
      await sendGroupUpdate({
        update_id: 3009,
        message: {
          message_id: 109,
          message_thread_id: topicId,
          is_topic_message: true,
          chat: { id: groupId, type: "supergroup", is_forum: true },
          from: { id: 2001, first_name: "Модер", username: "mod_dv" },
          text: "мут @newbie 10м флуд",
        },
      });
      const muteCall = calls.slice(beforeMod).find((c) => c.method === "restrictChatMember");
      assert.ok(muteCall);
      assert.equal(muteCall.body.user_id, 3001);
      assert.equal(muteCall.body.permissions.can_send_messages, false);
      assert.equal(calls.at(-1).body.message_thread_id, topicId);
      assert.ok(calls.at(-1).body.text.includes("10 мин."));

      // 7. 3 warns -> automatic 24h mute
      for (let w = 1; w <= 3; w += 1) {
        await sendGroupUpdate({
          update_id: 3010 + w,
          message: {
            message_id: 110 + w,
            message_thread_id: topicId,
            is_topic_message: true,
            chat: { id: groupId, type: "supergroup", is_forum: true },
            from: { id: 2001, first_name: "Модер", username: "mod_dv" },
            reply_to_message: { message_id: 101, from: { id: 3001, first_name: "Новичок", username: "newbie" } },
            text: `варн спам ${w}`,
          },
        });
      }
      assert.ok(calls.at(-1).body.text.includes("мут на 24 часа"));
      assert.equal(calls.at(-1).body.message_thread_id, topicId);

      // 8. "удалить" in reply deletes target message
      const beforeDel = calls.length;
      await sendGroupUpdate({
        update_id: 3015,
        message: {
          message_id: 115,
          message_thread_id: topicId,
          is_topic_message: true,
          chat: { id: groupId, type: "supergroup", is_forum: true },
          from: { id: 2001, first_name: "Модер", username: "mod_dv" },
          reply_to_message: { message_id: 105, from: { id: 3001, first_name: "Новичок" } },
          text: "удалить",
        },
      });
      assert.ok(calls.slice(beforeDel).some((c) => c.method === "deleteMessage" && c.body.message_id === 105));

      // 9. AI assistant responds in topic 77 when addressed with "бот ..."
      await sendGroupUpdate({
        update_id: 3016,
        message: {
          message_id: 116,
          message_thread_id: topicId,
          is_topic_message: true,
          chat: { id: groupId, type: "supergroup", is_forum: true },
          from: { id: 3002, first_name: "Артём" },
          text: "бот, как установить на Android?",
        },
      });
      assert.equal(calls.at(-1).method, "sendMessage");
      assert.equal(calls.at(-1).body.message_thread_id, topicId);
      assert.ok(calls.at(-1).body.text.includes("DarkVault.apk"));

      // 10. Rules, unmute, kick, ban, unban, warn + unwarn + warns, and DM "Задать вопрос"
      await sendGroupUpdate({
        update_id: 3017,
        message: {
          message_id: 117,
          message_thread_id: topicId,
          is_topic_message: true,
          chat: { id: groupId, type: "supergroup", is_forum: true },
          from: { id: 3002, first_name: "Артём" },
          text: "правила",
        },
      });
      assert.equal(calls.at(-1).body.message_thread_id, topicId);
      assert.ok(calls.at(-1).body.text.includes("ПРАВИЛА"));

      await sendGroupUpdate({
        update_id: 3018,
        message: {
          message_id: 118,
          message_thread_id: topicId,
          is_topic_message: true,
          chat: { id: groupId, type: "supergroup", is_forum: true },
          from: { id: 2001, first_name: "Модер" },
          text: "размут @newbie",
        },
      });
      assert.equal(calls.findLast((c) => c.method === "restrictChatMember").body.permissions.can_send_messages, true);

      await sendGroupUpdate({
        update_id: 3019,
        message: {
          message_id: 119,
          message_thread_id: topicId,
          is_topic_message: true,
          chat: { id: groupId, type: "supergroup", is_forum: true },
          from: { id: 2001, first_name: "Модер" },
          text: "кик @newbie проверка",
        },
      });
      assert.ok(calls.some((c) => c.method === "banChatMember" && c.body.user_id === 3001));
      assert.ok(calls.some((c) => c.method === "unbanChatMember" && c.body.user_id === 3001));

      await sendGroupUpdate({
        update_id: 3020,
        message: {
          message_id: 120,
          message_thread_id: topicId,
          is_topic_message: true,
          chat: { id: groupId, type: "supergroup", is_forum: true },
          from: { id: 2001, first_name: "Модер" },
          text: "варн @newbie тест снятия",
        },
      });
      await sendGroupUpdate({
        update_id: 3021,
        message: {
          message_id: 121,
          message_thread_id: topicId,
          is_topic_message: true,
          chat: { id: groupId, type: "supergroup", is_forum: true },
          from: { id: 2001, first_name: "Модер" },
          text: "варны @newbie",
        },
      });
      assert.ok(calls.at(-1).body.text.includes("1/3"));

      await sendGroupUpdate({
        update_id: 3022,
        message: {
          message_id: 122,
          message_thread_id: topicId,
          is_topic_message: true,
          chat: { id: groupId, type: "supergroup", is_forum: true },
          from: { id: 2001, first_name: "Модер" },
          text: "снять варн @newbie",
        },
      });
      assert.ok(calls.at(-1).body.text.includes("0/3"));

      // DM "Задать вопрос"
      await sendGroupUpdate({
        update_id: 3023,
        message: {
          message_id: 123,
          chat: { id: 555, type: "private" },
          from: { id: 555, first_name: "Player" },
          text: "Задать вопрос",
        },
      });
      assert.ok(calls.at(-1).body.text.includes("ЗАДАТЬ ВОПРОС"));
    }
  );
});
