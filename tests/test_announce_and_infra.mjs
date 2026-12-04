import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { resolveDarkVaultEnv, DARKVAULT_DEFAULTS } from "../scripts/env_config.mjs";
import {
  resolveReleaseVersion,
  collectGitCommits,
  findScreenshotFiles,
  buildFallbackAnnouncement,
  generateAiAnnouncement,
  postToTelegramChannel,
  postToVkWall,
  runAnnouncement,
  isAllowedVkUploadUrl,
} from "../scripts/announce_release.mjs";
import tgIndexWorker from "../workers/tg/index.js";
import vkIndexWorker from "../workers/vk/index.js";

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "darkvault-infra-test-"));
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
  const original = globalThis.fetch;
  globalThis.fetch = handler;
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      globalThis.fetch = original;
    });
}

test("resolveDarkVaultEnv applies safe defaults and validates inputs without leaking secrets", () => {
  const clean = resolveDarkVaultEnv({});
  assert.equal(clean.valid, true);
  assert.equal(clean.env.TELEGRAM_BOT_USERNAME, "darkvault_assistant_bot");
  assert.equal(clean.env.TELEGRAM_WEBHOOK_URL, "https://darkvaultassistantbot.maksimpoliebko100.workers.dev/");
  assert.equal(clean.env.TELEGRAM_ADMIN_ID, "7119488676");
  assert.equal(clean.env.VK_GROUP_ID, "243946710");
  assert.equal(clean.env.VK_GROUP_URL, "https://vk.com/club243946710");
  assert.equal(clean.env.VK_CONFIRMATION, "0375280e");
  assert.equal(clean.env.VK_ADMIN_USER_ID, "886852151");
  assert.equal(clean.env.BOT_REQUIRE_MODERATION, false);

  const custom = resolveDarkVaultEnv({
    BOT_REQUIRE_MODERATION: "true",
    TELEGRAM_BOT_USERNAME: "@darkvault_assistant_bot",
    TELEGRAM_CHANNEL_ID: "https://t.me/darkvault_game",
    VK_GROUP_ID: "-243946710",
  });
  assert.equal(custom.valid, true);
  assert.equal(custom.env.BOT_REQUIRE_MODERATION, true);
  assert.equal(custom.env.TELEGRAM_BOT_USERNAME, "darkvault_assistant_bot");
  assert.equal(custom.env.TELEGRAM_CHANNEL_ID, "@darkvault_game");
  assert.equal(custom.env.VK_GROUP_ID, "243946710");

  const invalid = resolveDarkVaultEnv(
    {
      TELEGRAM_WEBHOOK_URL: "http://insecure.example.com/",
      TELEGRAM_CHANNEL_ID: "bad channel!",
      TELEGRAM_BOT_TOKEN: "123:SUPER_SECRET_DO_NOT_LOG",
    },
    { required: ["BUTLER_API_KEY"] }
  );
  assert.equal(invalid.valid, false);
  assert.ok(invalid.errors.some((e) => e.includes("TELEGRAM_WEBHOOK_URL")));
  assert.ok(invalid.errors.some((e) => e.includes("TELEGRAM_CHANNEL_ID")));
  assert.ok(invalid.errors.some((e) => e.includes("BUTLER_API_KEY")));
  assert.equal(invalid.errors.join(" ").includes("SUPER_SECRET"), false);
  assert.equal(DARKVAULT_DEFAULTS.VK_CONFIRMATION, "0375280e");
});

test("workers/tg/index.js and workers/vk/index.js support full env vars, BOT_REQUIRE_MODERATION, and Linux formats", async () => {
  const tgCalls = [];
  const vkCalls = [];

  await withMockedFetch(
    async (url, init = {}) => {
      const urlStr = String(url);
      if (urlStr.startsWith("https://api.telegram.org/")) {
        tgCalls.push({ method: urlStr.split("/").pop(), body: JSON.parse(init.body || "{}") });
        return new Response(JSON.stringify({ ok: true, result: {} }), { status: 200 });
      }
      if (urlStr.startsWith("https://api.vk.com/method/")) {
        const method = urlStr.split("/").pop();
        const params = Object.fromEntries(new URLSearchParams(init.body || "").entries());
        vkCalls.push({ method, params });
        if (method === "users.get") {
          return new Response(JSON.stringify({ response: [{ id: 1001, first_name: "Анна", last_name: "Д." }] }), { status: 200 });
        }
        return new Response(JSON.stringify({ response: 1 }), { status: 200 });
      }
      throw new Error(`Unexpected URL: ${urlStr}`);
    },
    async () => {
      const tgEnv = {
        TELEGRAM_BOT_TOKEN: "tg-new-token",
        TELEGRAM_BOT_USERNAME: "darkvault_assistant_bot",
        TELEGRAM_WEBHOOK_URL: "https://darkvaultassistantbot.maksimpoliebko100.workers.dev/",
        TELEGRAM_WEBHOOK_SECRET: "wh-sec-new",
        TELEGRAM_ADMIN_ID: "7119488676",
        BOT_REQUIRE_MODERATION: "true",
      };

      const tgHealth = await (await tgIndexWorker.fetch(new Request("https://darkvaultassistantbot.maksimpoliebko100.workers.dev/"), tgEnv, makeCtx())).json();
      assert.equal(tgHealth.botUsername, "darkvault_assistant_bot");
      assert.equal(tgHealth.requireModeration, true);
      assert.equal("botToken" in tgHealth, false);

      // Download info mentions AppImage, .deb, .tar.gz
      const ctxDl = makeCtx();
      await tgIndexWorker.fetch(
        new Request("https://darkvaultassistantbot.maksimpoliebko100.workers.dev/", {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Telegram-Bot-Api-Secret-Token": "wh-sec-new" },
          body: JSON.stringify({
            update_id: 901,
            message: { message_id: 1, chat: { id: 42 }, from: { id: 42 }, text: "Скачать и запуск" },
          }),
        }),
        tgEnv,
        ctxDl
      );
      await ctxDl.flush();
      const dlText = tgCalls.at(-1).body.text;
      assert.ok(dlText.includes("DarkVault-x86_64.AppImage"));
      assert.ok(dlText.includes("DarkVault.deb"));
      assert.ok(dlText.includes("DarkVault-Linux.tar.gz"));

      // Moderation flag marks admin report in TG
      const ctxFb1 = makeCtx();
      await tgIndexWorker.fetch(
        new Request("https://darkvaultassistantbot.maksimpoliebko100.workers.dev/", {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Telegram-Bot-Api-Secret-Token": "wh-sec-new" },
          body: JSON.stringify({
            update_id: 902,
            message: { message_id: 2, chat: { id: 42 }, from: { id: 42 }, text: "Баг или идея" },
          }),
        }),
        tgEnv,
        ctxFb1
      );
      await ctxFb1.flush();

      const ctxFb2 = makeCtx();
      await tgIndexWorker.fetch(
        new Request("https://darkvaultassistantbot.maksimpoliebko100.workers.dev/", {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Telegram-Bot-Api-Secret-Token": "wh-sec-new" },
          body: JSON.stringify({
            update_id: 903,
            message: { message_id: 3, chat: { id: 42 }, from: { id: 42, first_name: "Maksim" }, text: "На Linux не сохраняется громкость" },
          }),
        }),
        tgEnv,
        ctxFb2
      );
      await ctxFb2.flush();
      const adminAlert = tgCalls.find((c) => String(c.body.chat_id) === "7119488676");
      assert.ok(adminAlert);
      assert.ok(adminAlert.body.text.includes("BOT_REQUIRE_MODERATION=true"));

      // VK Worker using VK_ADMIN_USER_ID default/custom & confirmation
      const vkEnv = {
        VK_GROUP_TOKEN: "vk-grp-token",
        VK_GROUP_ID: "243946710",
        VK_CONFIRMATION: "0375280e",
        VK_SECRET: "vk-sec",
        VK_ADMIN_USER_ID: "886852151",
      };
      const confirmRes = await vkIndexWorker.fetch(
        new Request("https://vk-worker.example.workers.dev/", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ type: "confirmation", group_id: 243946710, secret: "vk-sec" }),
        }),
        vkEnv,
        makeCtx()
      );
      assert.equal(await confirmRes.text(), "0375280e");

      const ctxVk = makeCtx();
      await vkIndexWorker.fetch(
        new Request("https://vk-worker.example.workers.dev/", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            type: "message_new",
            event_id: "vk_ev_99",
            secret: "vk-sec",
            object: { message: { peer_id: 1001, from_id: 1001, text: "Скачать и запуск" } },
          }),
        }),
        vkEnv,
        ctxVk
      );
      await ctxVk.flush();
      const vkDlMsg = vkCalls.find((c) => c.method === "messages.send")?.params?.message || "";
      assert.ok(vkDlMsg.includes("DarkVault-x86_64.AppImage"));
      assert.ok(vkDlMsg.includes("DarkVault.deb"));
    }
  );
});

test("announce_release finds screenshots safely, validates VK upload URLs, generates AI/fallback copy, and posts to TG media group + VK wall", async () => {
  const dir = makeTempDir();
  try {
    // 1. Version resolution and git log collection
    assert.equal(resolveReleaseVersion({ githubRef: "refs/tags/v1.4.2", githubRefName: "v1.4.2" }), "1.4.2");
    assert.equal(resolveReleaseVersion({ githubSha: "abcdef1234567" }), "alpha-abcdef1");

    const commits = collectGitCommits({
      cwd: dir,
      runGit: (args) => {
        if (args[0] === "describe") return "v1.4.1\n";
        return "abc1234 Оптимизирован рендер тумана\ndef5678 Добавлен босс 5 этажа\n1112223 Merge pull request #12\n";
      },
    });
    assert.equal(commits.length, 2);
    assert.equal(commits[0].hash, "abc1234");

    // 2. SSRF allowlist for VK upload_url
    assert.equal(isAllowedVkUploadUrl("https://pu.vk.com/c12345/upload.php"), true);
    assert.equal(isAllowedVkUploadUrl("https://sun9-12.userapi.com/upload"), true);
    assert.equal(isAllowedVkUploadUrl("http://pu.vk.com/upload.php"), false);
    assert.equal(isAllowedVkUploadUrl("https://169.254.169.254/latest"), false);
    assert.equal(isAllowedVkUploadUrl("https://evil.example.com/upload"), false);

    // 3. Screenshot discovery (max 4, skips non-images)
    assert.deepEqual(findScreenshotFiles(dir), []);
    const shotsDir = path.join(dir, "screenshots");
    fs.mkdirSync(shotsDir, { recursive: true });
    fs.writeFileSync(path.join(shotsDir, "01.png"), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    fs.writeFileSync(path.join(shotsDir, "02.jpg"), Buffer.from([255, 216, 255, 224]));
    fs.writeFileSync(path.join(shotsDir, "03.webp"), Buffer.from("RIFF1234WEBP"));
    fs.writeFileSync(path.join(shotsDir, "04.png"), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    fs.writeFileSync(path.join(shotsDir, "05.png"), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    fs.writeFileSync(path.join(shotsDir, "notes.txt"), "ignore me");

    const foundShots = findScreenshotFiles(dir, 4);
    assert.equal(foundShots.length, 4);
    assert.equal(foundShots.every((p) => !p.endsWith(".txt")), true);

    // 4. Fallback & Gemini generation
    const fallbackText = buildFallbackAnnouncement({ version: "1.4.2", commits });
    assert.ok(fallbackText.includes("https://maksim426.itch.io/darkvault-game"));
    assert.ok(fallbackText.includes("https://github.com/Maksim426/DARKVAULT-GAME/releases/latest"));
    assert.ok(fallbackText.includes("https://darkvault-1.ai.studio/"));

    const tgRequests = [];
    const vkRequests = [];
    let uploadIdx = 0;

    const result = await runAnnouncement({
      cwd: dir,
      rawEnv: {
        GEMINI_API_KEY: "gem-test",
        TELEGRAM_BOT_TOKEN: "tg-chan-token",
        TELEGRAM_CHANNEL_ID: "@darkvault_game",
        VK_USER_TOKEN: "vk-user-wall-token",
        VK_GROUP_ID: "243946710",
        GITHUB_SHA: "deadbeef99999",
      },
      runGit: (args) => (args[0] === "describe" ? "" : "abc1234 Ускорен старт подземелья на телефоне\n"),
      fetchFn: async (url, init = {}) => {
        const u = String(url);
        if (u.startsWith("https://generativelanguage.googleapis.com/")) {
          return new Response(
            JSON.stringify({
              candidates: [
                {
                  content: {
                    parts: [
                      {
                        text:
                          "🕯 Тьма сгущается в DARKVAULT (alpha-deadbee)!\n\n" +
                          "Что нового:\n• Ускорили генерацию комнат — первые секунды в подземелье теперь идут плавно.",
                      },
                    ],
                  },
                },
              ],
            }),
            { status: 200 }
          );
        }
        if (u.startsWith("https://api.telegram.org/")) {
          const method = u.split("/").pop();
          tgRequests.push({ method, isFormData: init.body instanceof FormData });
          return new Response(JSON.stringify({ ok: true, result: { message_id: 777 } }), { status: 200 });
        }
        if (u.startsWith("https://api.vk.com/method/")) {
          const method = u.split("/").pop();
          const params = Object.fromEntries(new URLSearchParams(init.body || "").entries());
          vkRequests.push({ method, params });
          if (method === "photos.getWallUploadServer") {
            return new Response(JSON.stringify({ response: { upload_url: "https://pu.vk.com/c999/upload.php" } }), { status: 200 });
          }
          if (method === "photos.saveWallPhoto") {
            uploadIdx += 1;
            return new Response(JSON.stringify({ response: [{ owner_id: -243946710, id: 500 + uploadIdx }] }), { status: 200 });
          }
          if (method === "wall.post") {
            return new Response(JSON.stringify({ response: { post_id: 1088 } }), { status: 200 });
          }
        }
        if (u === "https://pu.vk.com/c999/upload.php") {
          assert.ok(init.body instanceof FormData);
          return new Response(JSON.stringify({ server: 999, photo: "[{\"photo\":\"x\"}]", hash: "hh123" }), { status: 200 });
        }
        throw new Error(`Unexpected URL: ${u}`);
      },
    });

    assert.equal(result.usedGemini, true);
    assert.ok(result.text.includes("https://maksim426.itch.io/darkvault-game"));
    assert.ok(result.text.includes("https://github.com/Maksim426/DARKVAULT-GAME/releases/latest"));
    assert.ok(result.text.includes("https://darkvault-1.ai.studio/"));

    assert.equal(result.telegram.ok, true);
    assert.equal(result.telegram.mode, "sendMediaGroup");
    assert.equal(result.telegram.photosSent, 4);
    assert.equal(tgRequests[0].method, "sendMediaGroup");

    assert.equal(result.vk.ok, true);
    assert.equal(result.vk.postId, 1088);
    assert.equal(result.vk.photosAttached, 4);
    const wallPost = vkRequests.find((r) => r.method === "wall.post");
    assert.equal(wallPost.params.owner_id, "-243946710");
    assert.equal(wallPost.params.from_group, "1");
    assert.ok(wallPost.params.attachments.includes("photo-243946710_501"));

    // 5. Long text (>1024) splits TG caption + full message cleanly & fallback when AI fails
    const longText = "A".repeat(1150);
    const longTgCalls = [];
    const tgLongRes = await postToTelegramChannel({
      botToken: "t1",
      channelId: "-100123456",
      text: longText,
      version: "2.0.0",
      screenshotPaths: foundShots.slice(0, 2),
      fetchFn: async (url) => {
        longTgCalls.push(String(url).split("/").pop());
        return new Response(JSON.stringify({ ok: true, result: {} }), { status: 200 });
      },
    });
    assert.equal(tgLongRes.mode, "sendMediaGroup+sendMessage");
    assert.deepEqual(longTgCalls, ["sendMediaGroup", "sendMessage"]);

    // 6. VK fallback to text-only wall.post if photo upload fails
    const fallbackVkCalls = [];
    const vkFallbackRes = await postToVkWall({
      groupToken: "vk-grp-only",
      groupId: "243946710",
      text: "Обновление DARKVAULT без фото",
      screenshotPaths: foundShots.slice(0, 1),
      fetchFn: async (url) => {
        const m = String(url).split("/").pop();
        fallbackVkCalls.push(m);
        if (m === "photos.getWallUploadServer") {
          return new Response(JSON.stringify({ error: { error_code: 27, error_msg: "Group authorization failed" } }), { status: 200 });
        }
        return new Response(JSON.stringify({ response: { post_id: 222 } }), { status: 200 });
      },
    });
    assert.equal(vkFallbackRes.ok, true);
    assert.equal(vkFallbackRes.photosAttached, 0);
    assert.equal(vkFallbackRes.warnings.length, 1);

    // 7. generateAiAnnouncement falls back cleanly on Gemini 500
    const aiFailRes = await generateAiAnnouncement({
      apiKey: "bad",
      version: "1.5",
      commits: [{ hash: "1234567", subject: "Фикс звука" }],
      fetchFn: async () => new Response("server error", { status: 500 }),
    });
    assert.equal(aiFailRes.usedGemini, false);
    assert.ok(aiFailRes.text.includes("Фикс звука"));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("GitHub Actions workflows and worker configurations are properly wired without hardcoded secrets", () => {
  const buildWf = fs.readFileSync(path.resolve(".github/workflows/build-installers.yml"), "utf8");
  assert.ok(buildWf.includes("actions/checkout@v4"));
  assert.ok(buildWf.includes("fetch-depth: 25"));
  assert.ok(buildWf.includes("node scripts/announce_release.mjs"));
  assert.ok(buildWf.includes("maksim426/darkvault-game:windows"));

  const deployWf = fs.readFileSync(path.resolve(".github/workflows/deploy-workers.yml"), "utf8");
  assert.ok(deployWf.includes("workingDirectory: workers/tg"));
  assert.ok(deployWf.includes("workingDirectory: workers/vk"));
  assert.ok(deployWf.includes("darkvaultassistantbot.maksimpoliebko100.workers.dev"));

  for (const [name, content] of [
    ["build-installers.yml", buildWf],
    ["deploy-workers.yml", deployWf],
  ]) {
    const illegalIfs = content
      .split(/\r?\n/)
      .filter((line) => /^\s*if:\s*/.test(line) && /\bsecrets\./.test(line));
    assert.deepEqual(illegalIfs, [], `${name} must never reference secrets in if: expressions`);
  }

  const tgWrangler = fs.readFileSync(path.resolve("workers/tg/wrangler.toml"), "utf8");
  assert.ok(tgWrangler.includes('main = "index.js"'));
  assert.ok(tgWrangler.includes('TELEGRAM_ADMIN_ID = "7119488676"'));

  const vkWrangler = fs.readFileSync(path.resolve("workers/vk/wrangler.toml"), "utf8");
  assert.ok(vkWrangler.includes('main = "index.js"'));
  assert.ok(vkWrangler.includes('VK_GROUP_ID = "243946710"'));
  assert.ok(vkWrangler.includes('VK_CONFIRMATION = "0375280e"'));
});
