/**
 * DARKVAULT («Подземелье Тьмы») — Telegram Bot Worker (Cloudflare Workers, ES Module)
 *
 * Переменные окружения и секреты:
 * - TELEGRAM_BOT_TOKEN (или BOT_TOKEN)         — токен от @BotFather (секрет, обязательный)
 * - TELEGRAM_BOT_USERNAME                      — по умолчанию "darkvault_assistant_bot"
 * - TELEGRAM_WEBHOOK_URL                       — по умолчанию "https://darkvaultassistantbot.maksimpoliebko100.workers.dev/"
 * - TELEGRAM_ADMIN_ID (или ADMIN_ID)           — по умолчанию "7119488676" (можно список через запятую)
 * - TELEGRAM_CHANNEL_ID                        — username @... или ID -100... канала новостей (опционально)
 * - TELEGRAM_WEBHOOK_SECRET (или WEBHOOK_SECRET) — заголовок X-Telegram-Bot-Api-Secret-Token (опционально)
 * - VK_GROUP_URL                               — по умолчанию "https://vk.com/club243946710"
 * - BOT_REQUIRE_MODERATION                     — "true" / "false" (по умолчанию "false")
 * - GEMINI_API_KEY                             — ключ Gemini API для свободных вопросов (опционально)
 * - GEMINI_MODEL                               — по умолчанию "gemini-4-hydrogen"
 * - BOT_KV                                     — Cloudflare KV namespace (опционально)
 */

const DEFAULTS = Object.freeze({
  BOT_USERNAME: "darkvault_assistant_bot",
  WEBHOOK_URL: "https://darkvaultassistantbot.maksimpoliebko100.workers.dev/",
  ADMIN_ID: "7119488676",
  VK_GROUP_URL: "https://vk.com/club243946710",
  GEMINI_MODEL: "gemini-4-hydrogen",
  REQUIRE_MODERATION: false,
});

const LINKS = Object.freeze({
  itch: "https://maksim426.itch.io/darkvault-game",
  site: "https://darkvault-1.ai.studio/",
  github: "https://github.com/Maksim426/DARKVAULT-GAME",
  releases: "https://github.com/Maksim426/DARKVAULT-GAME/releases/latest",
  vk: "https://vk.com/club243946710",
  channel: "https://t.me/darkvault_game",
});

const BTN = Object.freeze({
  DOWNLOAD: "Скачать и запуск",
  SITE_MODS: "Сайт и моды",
  BUG_IDEA: "Баг или идея",
  ABOUT: "О проекте",
  CANCEL: "Отмена",
});

const FEEDBACK_TTL_SECONDS = 1800; // 30 минут
const DEDUP_TTL_SECONDS = 300;
const TELEGRAM_CHUNK_LIMIT = 3900;

// Резервное хранилище в памяти изолята на случай, если BOT_KV не привязан
const memoryState = new Map();
const memoryDedup = new Map();

function readFirst(env, keys, fallback = "") {
  for (const k of keys) {
    const val = env?.[k];
    if (val !== undefined && val !== null && String(val).trim() !== "") {
      return String(val).trim();
    }
  }
  return fallback;
}

function parseBool(value, fallback = false) {
  if (value === undefined || value === null || String(value).trim() === "") return fallback;
  const norm = String(value).trim().toLowerCase();
  if (norm === "true" || norm === "1" || norm === "yes") return true;
  if (norm === "false" || norm === "0" || norm === "no") return false;
  return fallback;
}

export function resolveTgWorkerConfig(env = {}) {
  const botToken = readFirst(env, ["TELEGRAM_BOT_TOKEN", "BOT_TOKEN"], "");
  const rawUsername = readFirst(env, ["TELEGRAM_BOT_USERNAME"], DEFAULTS.BOT_USERNAME).replace(/^@+/, "");
  const botUsername = /^[a-zA-Z0-9_]{3,64}$/.test(rawUsername) ? rawUsername : DEFAULTS.BOT_USERNAME;

  const rawWebhookUrl = readFirst(env, ["TELEGRAM_WEBHOOK_URL"], DEFAULTS.WEBHOOK_URL);
  let webhookUrl = DEFAULTS.WEBHOOK_URL;
  try {
    const parsed = new URL(rawWebhookUrl);
    if (parsed.protocol === "https:") webhookUrl = parsed.toString();
  } catch (_) {}

  const webhookSecret = readFirst(env, ["TELEGRAM_WEBHOOK_SECRET", "WEBHOOK_SECRET"], "");
  const adminRaw = readFirst(
    env,
    ["TELEGRAM_ADMIN_ID", "TELEGRAM_ADMIN_CHAT_ID", "ADMIN_ID"],
    DEFAULTS.ADMIN_ID
  );
  const adminIds = adminRaw
    .split(",")
    .map((s) => s.trim())
    .filter((s) => /^-?\d{4,20}$/.test(s));

  const channelId = readFirst(env, ["TELEGRAM_CHANNEL_ID"], "");
  const rawVkUrl = readFirst(env, ["VK_GROUP_URL"], LINKS.vk);
  let vkGroupUrl = LINKS.vk;
  try {
    const u = new URL(rawVkUrl);
    if (u.protocol === "https:" && /^(?:www\.)?vk\.com$/i.test(u.hostname)) {
      vkGroupUrl = u.toString();
    }
  } catch (_) {}

  const requireModeration = parseBool(env.BOT_REQUIRE_MODERATION, DEFAULTS.REQUIRE_MODERATION);
  const geminiApiKey = readFirst(env, ["GEMINI_API_KEY"], "");
  const rawModel = readFirst(env, ["GEMINI_MODEL"], DEFAULTS.GEMINI_MODEL);
  const geminiModel = /^[a-zA-Z0-9._-]{3,80}$/.test(rawModel) ? rawModel : DEFAULTS.GEMINI_MODEL;

  const channelUrl =
    channelId && /^@[a-zA-Z0-9_]{4,64}$/.test(channelId)
      ? `https://t.me/${channelId.slice(1)}`
      : LINKS.channel;

  return {
    botToken,
    botUsername,
    webhookUrl,
    webhookSecret,
    adminIds,
    channelId,
    channelUrl,
    vkGroupUrl,
    requireModeration,
    geminiApiKey,
    geminiModel,
  };
}

function buildSystemPrompt(cfg) {
  return `Ты официальный бот-ассистент и помощник поддержки инди-игры DARKVAULT («Подземелье Тьмы»).
Отвечай всегда на русском языке, кратко, чётко, дружелюбно и в лёгкой нуарной стилистике игры. Никогда не выдумывай несуществующие факты, чит-коды или секреты разработки.

Точные факты о DARKVAULT («Подземелье Тьмы»):
- Жанр и технологии: процедурный монохромный нуар-рогалик на Python (Pygame + Pillow).
- Ключевая особенность: вся графика, 2D-освещение с конусом фонаря и звук (волновой синтез PCM) генерируются кодом на лету — без внешних спрайтов и аудиофайлов.
- Контент: 22 героя, 123 артефакта, 66 боссов, 23 типа врагов, 7 режимов игры, встроенный редактор комнат, консоль разработчика и лор из 12 глав.
- Поддерживаемые платформы:
  1) Android: файл DarkVault.apk (установка прямо на телефон, при необходимости разрешить установку из неизвестных источников; сенсорное мультитач-управление).
  2) Windows: DarkVault.exe (портативный запуск; если сработает SmartScreen — «Подробнее» → «Выполнить в любом случае»).
  3) Linux: DarkVault-x86_64.AppImage (chmod +x DarkVault-x86_64.AppImage && ./DarkVault-x86_64.AppImage), DarkVault.deb (sudo apt install ./DarkVault.deb) или архив DarkVault-Linux.tar.gz (распаковать, затем chmod +x ./DarkVault и ./DarkVault).
- Горячие клавиши: L — переключение языка (RU / EN), F11 или Alt+Enter — полный экран.
- Официальные ссылки:
  • Сайт и портал модов (.py): ${LINKS.site}
  • Страница на itch.io: ${LINKS.itch}
  • Релизы GitHub: ${LINKS.releases}
  • Telegram-канал: ${cfg.channelUrl}
  • Сообщество ВКонтакте: ${cfg.vkGroupUrl}

Если пользователь хочет сообщить о баге, краше или предложить идею, подскажи нажать кнопку «Баг или идея», чтобы сообщение сразу ушло разработчику.`;
}

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
}

function timingSafeEqual(a, b) {
  const enc = new TextEncoder();
  const bufA = enc.encode(String(a || ""));
  const bufB = enc.encode(String(b || ""));
  const maxLen = Math.max(bufA.length, bufB.length);
  let diff = bufA.length ^ bufB.length;
  for (let i = 0; i < maxLen; i += 1) {
    diff |= (bufA[i] ?? 0) ^ (bufB[i] ?? 0);
  }
  return diff === 0 && bufA.length > 0;
}

export function splitMessage(text, maxLen = TELEGRAM_CHUNK_LIMIT) {
  const source = String(text || "").trim();
  if (!source) return [];
  if (source.length <= maxLen) return [source];

  const chunks = [];
  let rest = source;
  while (rest.length > maxLen) {
    let splitIdx = rest.lastIndexOf("\n\n", maxLen);
    if (splitIdx < Math.floor(maxLen * 0.4)) {
      splitIdx = rest.lastIndexOf("\n", maxLen);
    }
    if (splitIdx < Math.floor(maxLen * 0.4)) {
      splitIdx = rest.lastIndexOf(" ", maxLen);
    }
    if (splitIdx <= 0) {
      splitIdx = maxLen;
    }
    chunks.push(rest.slice(0, splitIdx).trim());
    rest = rest.slice(splitIdx).trim();
  }
  if (rest) chunks.push(rest);
  return chunks;
}

function mainReplyKeyboard() {
  return {
    keyboard: [
      [{ text: BTN.DOWNLOAD }, { text: BTN.SITE_MODS }],
      [{ text: BTN.BUG_IDEA }, { text: BTN.ABOUT }],
    ],
    resize_keyboard: true,
    is_persistent: true,
  };
}

function cancelReplyKeyboard() {
  return {
    keyboard: [[{ text: BTN.CANCEL }]],
    resize_keyboard: true,
    one_time_keyboard: true,
  };
}

function downloadInlineKeyboard() {
  return {
    inline_keyboard: [
      [
        { text: "🎮 itch.io", url: LINKS.itch },
        { text: "📦 GitHub Releases", url: LINKS.releases },
      ],
      [
        { text: "🌐 Сайт и моды", url: LINKS.site },
        { text: "🐞 Баг или идея", callback_data: "menu:feedback" },
      ],
      [{ text: "⬅️ Главное меню", callback_data: "menu:main" }],
    ],
  };
}

function siteInlineKeyboard(cfg) {
  return {
    inline_keyboard: [
      [{ text: "🌐 Открыть darkvault-1.ai.studio", url: LINKS.site }],
      [
        { text: "📣 Канал ТГ", url: cfg.channelUrl },
        { text: "👥 Группа ВК", url: cfg.vkGroupUrl },
      ],
      [{ text: "💻 GitHub", url: LINKS.github }],
      [{ text: "⬅️ Главное меню", callback_data: "menu:main" }],
    ],
  };
}

function aboutInlineKeyboard() {
  return {
    inline_keyboard: [
      [
        { text: "⬇️ Скачать и запуск", callback_data: "menu:download" },
        { text: "🌐 Сайт и моды", callback_data: "menu:site" },
      ],
      [{ text: "🐞 Баг или идея", callback_data: "menu:feedback" }],
    ],
  };
}

function getMainMenuText(firstName = "") {
  const greet = firstName ? `Привет, ${firstName}!` : "Привет!";
  return (
    `🕯 ${greet}\n` +
    `Я бот-ассистент и поддержки игры DARKVAULT («Подземелье Тьмы»).\n\n` +
    `Выберите нужный раздел в меню ниже или просто задайте вопрос об игре текстом:`
  );
}

function getDownloadText() {
  return (
    `СКАЧАТЬ И ЗАПУСК DARKVAULT\n\n` +
    `Прямые сборки релизов:\n` +
    `• Android (.APK): https://github.com/Maksim426/DARKVAULT-GAME/releases/latest/download/DarkVault.apk\n` +
    `• Windows (.EXE): https://github.com/Maksim426/DARKVAULT-GAME/releases/latest/download/DarkVault.exe\n` +
    `• Linux (AppImage): https://github.com/Maksim426/DARKVAULT-GAME/releases/latest/download/DarkVault-x86_64.AppImage\n` +
    `• Linux (.deb): https://github.com/Maksim426/DARKVAULT-GAME/releases/latest/download/DarkVault.deb\n` +
    `• Linux (Tar.gz): https://github.com/Maksim426/DARKVAULT-GAME/releases/latest/download/DarkVault-Linux.tar.gz\n\n` +
    `Официальные площадки:\n` +
    `• itch.io: ${LINKS.itch}\n` +
    `• Портал модов: ${LINKS.site}\n` +
    `• GitHub Releases: ${LINKS.releases}\n\n` +
    `Android (DarkVault.apk)\n` +
    `Скачайте DarkVault.apk прямо на телефон и подтвердите установку. Распаковка и ПК не нужны.\n\n` +
    `Windows (DarkVault.exe)\n` +
    `Скачайте DarkVault.exe и запустите. Если сработает SmartScreen, нажмите Подробнее -> Выполнить в любом случае.\n\n` +
    `Linux (AppImage / .deb / .tar.gz)\n` +
    `chmod +x ./DarkVault && ./DarkVault\n\n` +
    `Полезные клавиши:\n` +
    `• L — переключение языка (RU / EN)\n` +
    `• F11 / Alt+Enter — полный экран`
  );
}

function getSiteModsText(cfg) {
  return (
    `🌐 САЙТ, МОДЫ И СООБЩЕСТВО DARKVAULT\n\n` +
    `• Портал и моды (.py): ${LINKS.site}\n` +
    `На сайте доступны актуальные сборки, браузерный редактор модов на Python, проверка кода и каталог готовых модификаций.\n\n` +
    `• itch.io: ${LINKS.itch}\n` +
    `• GitHub: ${LINKS.github}\n` +
    `• Telegram-канал новостей: ${cfg.channelUrl}\n` +
    `• Группа ВКонтакте: ${cfg.vkGroupUrl}\n\n` +
    `Чтобы установить пользовательский мод, скачайте .py-файл с портала и поместите его в папку community_mods рядом с игрой (или в папку модов на Android/ПК).`
  );
}

function getAboutText(cfg) {
  return (
    `🗝 О ПРОЕКТЕ DARKVAULT («Подземелье Тьмы»)\n\n` +
    `DARKVAULT — процедурный монохромный нуар-рогалик на Python (Pygame + Pillow).\n\n` +
    `⚙️ Технология без ассетов:\n` +
    `Вся графика, 2D-освещение с конусом фонаря и звук (волновой синтез) генерируются кодом на лету — без внешних спрайтов и аудиофайлов.\n\n` +
    `📦 Масштаб игры:\n` +
    `• 22 героя и 123 артефакта\n` +
    `• 66 боссов и 23 типа врагов\n` +
    `• 7 режимов игры\n` +
    `• Редактор комнат, консоль разработчика и лор из 12 глав\n\n` +
    `Сайт: ${LINKS.site}\n` +
    `Исходники: ${LINKS.github}\n` +
    `Группа ВК: ${cfg.vkGroupUrl}`
  );
}

function getFeedbackPromptText() {
  return (
    `🐞 БАГ ИЛИ ИДЕЯ ДЛЯ DARKVAULT\n\n` +
    `Напишите следующим сообщением описание проблемы или предложение. Можно прикрепить скриншот или лог — я учту вложения и перешлю всё разработчику.\n\n` +
    `Желательно указать платформу: Android, Windows или Linux.\n` +
    `Для отмены отправьте /cancel или нажмите «${BTN.CANCEL}».`
  );
}

async function getUserState(env, userId) {
  const key = `tg:state:${userId}`;
  if (env.BOT_KV) {
    try {
      const raw = await env.BOT_KV.get(key);
      if (!raw) return null;
      return JSON.parse(raw);
    } catch (_) {
      return null;
    }
  }
  const entry = memoryState.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    memoryState.delete(key);
    return null;
  }
  return entry.value;
}

async function setUserState(env, userId, value) {
  const key = `tg:state:${userId}`;
  if (env.BOT_KV) {
    await env.BOT_KV.put(key, JSON.stringify(value), {
      expirationTtl: FEEDBACK_TTL_SECONDS,
    });
    return;
  }
  memoryState.set(key, {
    value,
    expiresAt: Date.now() + FEEDBACK_TTL_SECONDS * 1000,
  });
}

async function clearUserState(env, userId) {
  const key = `tg:state:${userId}`;
  if (env.BOT_KV) {
    await env.BOT_KV.delete(key);
  }
  memoryState.delete(key);
}

async function isDuplicateUpdate(env, updateId) {
  if (updateId === undefined || updateId === null) return false;
  const key = `tg:dedup:${updateId}`;
  if (env.BOT_KV) {
    try {
      const existing = await env.BOT_KV.get(key);
      if (existing) return true;
      await env.BOT_KV.put(key, "1", { expirationTtl: DEDUP_TTL_SECONDS });
      return false;
    } catch (_) {
      return false;
    }
  }
  const now = Date.now();
  for (const [k, exp] of memoryDedup.entries()) {
    if (exp <= now) memoryDedup.delete(k);
  }
  if (memoryDedup.has(key)) return true;
  memoryDedup.set(key, now + DEDUP_TTL_SECONDS * 1000);
  return false;
}

function isAdminUser(cfg, userId, chatId) {
  return cfg.adminIds.includes(String(userId)) || cfg.adminIds.includes(String(chatId));
}

function detectGamePlatformFromText(text) {
  const low = String(text || "").toLowerCase();
  const hits = [];
  if (/\b(android|apk|андроид|телефон|samsung|xiaomi|redmi|poco)\b/i.test(low)) hits.push("Android");
  if (/\b(windows|win10|win11|exe|виндовс|винда|пк)\b/i.test(low)) hits.push("Windows");
  if (/\b(linux|ubuntu|debian|arch|appimage|tar\.gz|линукс|hyprland)\b/i.test(low)) hits.push("Linux");
  return hits.length > 0 ? hits.join(", ") : "не указана в тексте";
}

function inspectTelegramAttachments(msg) {
  const types = [];
  let count = 0;
  if (Array.isArray(msg.photo) && msg.photo.length > 0) {
    count += 1;
    types.push("фото");
  }
  if (msg.document) {
    count += 1;
    types.push(msg.document.file_name ? `документ (${msg.document.file_name})` : "документ");
  }
  if (msg.video) {
    count += 1;
    types.push("видео");
  }
  if (msg.animation) {
    count += 1;
    types.push("GIF/анимация");
  }
  if (msg.voice) {
    count += 1;
    types.push("голосовое");
  }
  if (msg.audio) {
    count += 1;
    types.push("аудио");
  }
  if (msg.video_note) {
    count += 1;
    types.push("видеосообщение");
  }
  if (msg.sticker) {
    count += 1;
    types.push("стикер");
  }
  return { count, summary: count > 0 ? `${count} (${types.join(", ")})` : "0" };
}

async function callTelegramApi(cfg, method, payload) {
  if (!cfg.botToken) {
    throw new Error("Missing TELEGRAM_BOT_TOKEN / BOT_TOKEN secret");
  }
  const res = await fetch(`https://api.telegram.org/bot${cfg.botToken}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    console.error(`Telegram API ${method} failed (${res.status}):`, errText.slice(0, 300));
  }
  return res;
}

async function sendTelegramMessage(cfg, chatId, text, replyMarkup = undefined) {
  const chunks = splitMessage(text, TELEGRAM_CHUNK_LIMIT);
  for (let i = 0; i < chunks.length; i += 1) {
    const isLast = i === chunks.length - 1;
    const body = {
      chat_id: chatId,
      text: chunks[i],
      disable_web_page_preview: true,
    };
    if (isLast && replyMarkup) {
      body.reply_markup = replyMarkup;
    }
    await callTelegramApi(cfg, "sendMessage", body);
  }
}

async function askGeminiAssistant(cfg, userText) {
  if (!cfg.geminiApiKey) return null;
  const candidateModels = [cfg.geminiModel, "gemini-3.5-flash-lite"].filter(
    (m, i, arr) => m && arr.indexOf(m) === i
  );

  for (const model of candidateModels) {
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 7000);
    try {
      const res = await fetch(endpoint, {
        method: "POST",
        signal: controller.signal,
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": cfg.geminiApiKey,
          "User-Agent": "aistudio-build",
        },
        body: JSON.stringify({
          systemInstruction: {
            parts: [{ text: buildSystemPrompt(cfg) }],
          },
          contents: [
            {
              role: "user",
              parts: [{ text: String(userText || "").slice(0, 2000) }],
            },
          ],
        }),
      });

      if (!res.ok) {
        const errBody = await res.text().catch(() => "");
        console.error(`Gemini API error [${model}] (${res.status}):`, errBody.slice(0, 300));
        continue;
      }

      const data = await res.json();
      const parts = data?.candidates?.[0]?.content?.parts;
      if (!Array.isArray(parts)) continue;
      const answer = parts
        .map((p) => (typeof p?.text === "string" ? p.text : ""))
        .join("")
        .trim();
      if (answer) return answer;
    } catch (err) {
      console.error(`Gemini fetch error [${model}]:`, err instanceof Error ? err.message : String(err));
    } finally {
      clearTimeout(timer);
    }
  }
  return null;
}

function normalizeMenuAction(rawText, callbackData = "") {
  const cb = String(callbackData || "").trim();
  if (cb === "menu:main") return "menu";
  if (cb === "menu:download") return "download";
  if (cb === "menu:site") return "site";
  if (cb === "menu:feedback") return "feedback";
  if (cb === "menu:about") return "about";
  if (cb === "menu:cancel") return "cancel";

  const text = String(rawText || "").trim();
  const low = text.toLowerCase();
  if (low === "/start" || low.startsWith("/start ") || low === "/menu" || low === "меню" || low === "главное меню") {
    return "menu";
  }
  if (low === "/cancel" || low === "отмена" || low === BTN.CANCEL.toLowerCase()) {
    return "cancel";
  }
  if (text === BTN.DOWNLOAD || low === "/download" || low === "/apk" || low === "/exe" || low === "/linux" || low === "/builds" || low === "/releases" || low === "скачать" || low === "скачать и запуск" || low === "apk" || low === "exe") {
    return "download";
  }
  if (text === BTN.SITE_MODS || low === "/mods" || low === "/site" || low === "сайт и моды") {
    return "site";
  }
  if (text === BTN.BUG_IDEA || low === "/bug" || low === "/idea" || low === "/feedback" || low === "баг или идея") {
    return "feedback";
  }
  if (text === BTN.ABOUT || low === "/about" || low === "о проекте") {
    return "about";
  }
  return null;
}

async function handleAction(env, cfg, chatId, userId, firstName, action) {
  if (action === "menu") {
    await clearUserState(env, userId);
    await sendTelegramMessage(cfg, chatId, getMainMenuText(firstName), mainReplyKeyboard());
    return;
  }
  if (action === "cancel") {
    const prev = await getUserState(env, userId);
    await clearUserState(env, userId);
    const msg = prev
      ? "Отправка обращения отменена. Возвращаю главное меню."
      : "Вы в главном меню DARKVAULT.";
    await sendTelegramMessage(cfg, chatId, msg, mainReplyKeyboard());
    return;
  }
  if (action === "download") {
    await clearUserState(env, userId);
    await sendTelegramMessage(cfg, chatId, getDownloadText(), downloadInlineKeyboard());
    return;
  }
  if (action === "site") {
    await clearUserState(env, userId);
    await sendTelegramMessage(cfg, chatId, getSiteModsText(cfg), siteInlineKeyboard(cfg));
    return;
  }
  if (action === "about") {
    await clearUserState(env, userId);
    await sendTelegramMessage(cfg, chatId, getAboutText(cfg), aboutInlineKeyboard());
    return;
  }
  if (action === "feedback") {
    await setUserState(env, userId, { mode: "awaiting_feedback", createdAt: Date.now() });
    await sendTelegramMessage(cfg, chatId, getFeedbackPromptText(), cancelReplyKeyboard());
  }
}

async function handleFeedbackSubmission(env, cfg, msg, userId, chatId) {
  const from = msg.from || {};
  const fullName = [from.first_name, from.last_name].filter(Boolean).join(" ") || "Игрок";
  const username = from.username ? `@${from.username}` : "без @username";
  const bodyText = String(msg.text || msg.caption || "").trim();
  const attachments = inspectTelegramAttachments(msg);
  const osGuess = detectGamePlatformFromText(bodyText);
  const moderationLine = cfg.requireModeration
    ? `• Модерация: Требуется проверка модератором (BOT_REQUIRE_MODERATION=true)\n`
    : `• Модерация: Без премодерации\n`;

  const adminReport =
    `📩 НОВОЕ ОБРАЩЕНИЕ ПО DARKVAULT (Telegram)\n` +
    `• Отправитель: ${fullName} (${username})\n` +
    `• ID пользователя: ${userId} (чат: ${chatId})\n` +
    `• Платформа мессенджера: Telegram (@${cfg.botUsername})\n` +
    `• Упомянутая ОС: ${osGuess}\n` +
    `• Вложений: ${attachments.summary}\n` +
    moderationLine +
    `\n💬 Сообщение:\n${bodyText || "(без текста — отправлено только вложение)"}\n\n` +
    `Ответить игроку: /reply ${chatId} <текст ответа>`;

  for (const adminId of cfg.adminIds) {
    await sendTelegramMessage(cfg, adminId, adminReport);
    if (attachments.count > 0 && msg.message_id) {
      await callTelegramApi(cfg, "copyMessage", {
        chat_id: adminId,
        from_chat_id: chatId,
        message_id: msg.message_id,
      });
    }
  }

  await clearUserState(env, userId);
  let userReply;
  if (cfg.requireModeration) {
    userReply =
      "✅ Спасибо! Ваше обращение отправлено на модерацию администратору. После проверки ответ придёт прямо в этот чат.";
  } else if (cfg.adminIds.length > 0) {
    userReply =
      "✅ Спасибо! Ваше обращение отправлено разработчику. Если потребуется уточнение, ответ придёт прямо в этот чат.";
  } else {
    userReply = "✅ Сообщение принято. Возвращаю главное меню.";
  }
  await sendTelegramMessage(cfg, chatId, userReply, mainReplyKeyboard());
}

async function processTelegramUpdate(env, cfg, update) {
  if (!update || typeof update !== "object") return;
  if (await isDuplicateUpdate(env, update.update_id)) return;

  if (update.callback_query) {
    const cq = update.callback_query;
    if (cq.id) {
      await callTelegramApi(cfg, "answerCallbackQuery", { callback_query_id: cq.id });
    }
    const chatId = String(cq.message?.chat?.id || cq.from?.id || "");
    const userId = String(cq.from?.id || chatId);
    const firstName = String(cq.from?.first_name || "").trim();
    if (!chatId) return;

    const action = normalizeMenuAction("", cq.data || "");
    if (action) {
      await handleAction(env, cfg, chatId, userId, firstName, action);
    }
    return;
  }

  const msg = update.message;
  if (!msg || !msg.chat) return;
  const chatId = String(msg.chat.id);
  const userId = String(msg.from?.id || chatId);
  const firstName = String(msg.from?.first_name || "").trim();
  const rawText = String(msg.text || msg.caption || "").trim();

  // Команда администратора для ответа пользователю: /reply <chat_id> <текст>
  if (rawText.startsWith("/reply ") && isAdminUser(cfg, userId, chatId)) {
    const match = rawText.match(/^\/reply\s+(-?\d+)\s+([\s\S]+)$/);
    if (!match) {
      await sendTelegramMessage(cfg, chatId, "Формат: /reply <chat_id> <текст ответа>");
      return;
    }
    const [, targetChatId, replyBody] = match;
    await sendTelegramMessage(
      cfg,
      targetChatId,
      `💬 Ответ разработчика DARKVAULT:\n\n${replyBody.trim()}`,
      mainReplyKeyboard()
    );
    await sendTelegramMessage(cfg, chatId, `✅ Ответ отправлен пользователю ${targetChatId}.`);
    return;
  }

  const action = normalizeMenuAction(rawText);
  if (action) {
    await handleAction(env, cfg, chatId, userId, firstName, action);
    return;
  }

  const state = await getUserState(env, userId);
  if (state?.mode === "awaiting_feedback") {
    await handleFeedbackSubmission(env, cfg, msg, userId, chatId);
    return;
  }

  if (rawText) {
    const aiAnswer = await askGeminiAssistant(cfg, rawText);
    if (aiAnswer) {
      await sendTelegramMessage(cfg, chatId, aiAnswer, mainReplyKeyboard());
      return;
    }
  }

  const fallbackText = cfg.geminiApiKey
    ? `Сейчас ИИ-ассистент временно недоступен. Пожалуйста, воспользуйтесь кнопками меню ниже или нажмите «${BTN.BUG_IDEA}», чтобы написать разработчику напрямую.`
    : `Я помогу скачать DARKVAULT, найти моды или передать сообщение разработчику.\n\nВыберите раздел в меню ниже или нажмите «${BTN.BUG_IDEA}», если хотите задать вопрос автору игры напрямую.`;
  await sendTelegramMessage(cfg, chatId, fallbackText, mainReplyKeyboard());
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const cfg = resolveTgWorkerConfig(env);

    if (request.method === "GET") {
      return jsonResponse({
        ok: true,
        service: "darkvault-telegram-worker",
        botUsername: cfg.botUsername,
        webhookUrl: cfg.webhookUrl,
        kvEnabled: Boolean(env.BOT_KV),
        geminiEnabled: Boolean(cfg.geminiApiKey),
        requireModeration: cfg.requireModeration,
        path: url.pathname,
      });
    }

    if (request.method !== "POST") {
      return new Response("Method Not Allowed", { status: 405 });
    }

    if (cfg.webhookSecret) {
      const providedSecret = request.headers.get("X-Telegram-Bot-Api-Secret-Token") || "";
      if (!timingSafeEqual(providedSecret, cfg.webhookSecret)) {
        return new Response("Unauthorized", { status: 401 });
      }
    }

    let update;
    try {
      update = await request.json();
    } catch (_) {
      return new Response("Bad Request", { status: 400 });
    }

    const work = processTelegramUpdate(env, cfg, update).catch((err) => {
      console.error("Telegram Worker unhandled error:", err instanceof Error ? err.message : String(err));
    });

    if (ctx && typeof ctx.waitUntil === "function") {
      ctx.waitUntil(work);
    } else {
      await work;
    }

    return jsonResponse({ ok: true });
  },
};
