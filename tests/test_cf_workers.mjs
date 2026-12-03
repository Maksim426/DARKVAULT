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
