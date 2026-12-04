/**
 * DARKVAULT («Подземелье Тьмы») — ВКонтакте Callback API Worker (Cloudflare Workers, ES Module)
 *
 * Переменные окружения и секреты:
 * - VK_GROUP_TOKEN                             — ключ доступа сообщества с правами messages (секрет, обязательный)
 * - VK_SECRET                                  — секретный ключ Callback API (секрет)
 * - VK_GROUP_ID                                — по умолчанию "243946710"
 * - VK_GROUP_URL                               — по умолчанию "https://vk.com/club243946710"
 * - VK_CONFIRMATION                            — по умолчанию "0375280e"
 * - VK_ADMIN_USER_ID (или ADMIN_VK_ID)         — по умолчанию "886852151" (можно список через запятую)
 * - BOT_REQUIRE_MODERATION                     — "true" / "false" (по умолчанию "false")
 * - GEMINI_API_KEY                             — ключ Gemini API для свободных вопросов (опционально)
 * - GEMINI_MODEL                               — по умолчанию "gemini-4-hydrogen"
 * - BOT_KV                                     — Cloudflare KV namespace (опционально)
 */

const DEFAULTS = Object.freeze({
  VK_GROUP_ID: "243946710",
  VK_GROUP_URL: "https://vk.com/club243946710",
  VK_CONFIRMATION: "0375280e",
  VK_ADMIN_USER_ID: "886852151",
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

const VK_API_VERSION = "5.199";
const FEEDBACK_TTL_SECONDS = 1800; // 30 минут
const DEDUP_TTL_SECONDS = 300;
const VK_CHUNK_LIMIT = 3800;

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

export function resolveVkWorkerConfig(env = {}) {
  const vkGroupToken = readFirst(env, ["VK_GROUP_TOKEN"], "");
  const vkSecret = readFirst(env, ["VK_SECRET"], "");
  const vkGroupId = readFirst(env, ["VK_GROUP_ID"], DEFAULTS.VK_GROUP_ID).replace(/^-/, "");

  const rawVkUrl = readFirst(env, ["VK_GROUP_URL"], DEFAULTS.VK_GROUP_URL);
  let vkGroupUrl = DEFAULTS.VK_GROUP_URL;
  try {
    const u = new URL(rawVkUrl);
    if (u.protocol === "https:" && /^(?:www\.)?vk\.com$/i.test(u.hostname)) {
      vkGroupUrl = u.toString();
    }
  } catch (_) {}

  const vkConfirmation = readFirst(
    env,
    ["VK_CONFIRMATION", "VK_CONFIRMATION_TOKEN"],
    DEFAULTS.VK_CONFIRMATION
  );

  const adminRaw = readFirst(
    env,
    ["VK_ADMIN_USER_ID", "ADMIN_VK_ID"],
    DEFAULTS.VK_ADMIN_USER_ID
  );
  const adminIds = adminRaw
    .split(",")
    .map((s) => s.trim())
    .filter((s) => /^\d{1,20}$/.test(s));

  const requireModeration = parseBool(env.BOT_REQUIRE_MODERATION, DEFAULTS.REQUIRE_MODERATION);
  const geminiApiKey = readFirst(env, ["GEMINI_API_KEY"], "");
  const rawModel = readFirst(env, ["GEMINI_MODEL"], DEFAULTS.GEMINI_MODEL);
  const geminiModel = /^[a-zA-Z0-9._-]{3,80}$/.test(rawModel) ? rawModel : DEFAULTS.GEMINI_MODEL;

  return {
    vkGroupToken,
    vkSecret,
    vkGroupId,
    vkGroupUrl,
    vkConfirmation,
    adminIds,
    requireModeration,
    geminiApiKey,
    geminiModel,
  };
}

function buildSystemPrompt(cfg) {
  return `Ты официальный бот-ассистент и помощник поддержки инди-игры DARKVAULT («Подземелье Тьмы») в сообществе ВКонтакте.
Отвечай на русском языке, кратко, чётко, дружелюбно и в лёгкой нуарной стилистике. Не придумывай несуществующие факты или секреты разработки.

Точные факты о DARKVAULT («Подземелье Тьмы»):
- Жанр и движок: процедурный монохромный нуар-рогалик на Python (Pygame + Pillow).
- Особенность: вся графика, 2D-освещение с конусом фонаря и звук (волновой синтез PCM) генерируются кодом на лету — без внешних спрайтов и аудиофайлов.
- Контент: 22 героя, 123 артефакта, 66 боссов, 23 типа врагов, 7 режимов игры, встроенный редактор комнат, консоль разработчика и лор из 12 глав.
- Платформы:
  1) Android: DarkVault.apk (прямая установка на телефон, без ПК; широкое сенсорное мультитач-управление).
  2) Windows: DarkVault.exe (портативный запуск; при срабатывании SmartScreen — «Подробнее» → «Выполнить в любом случае»).
  3) Linux: DarkVault-x86_64.AppImage (chmod +x DarkVault-x86_64.AppImage && ./DarkVault-x86_64.AppImage), DarkVault.deb (sudo apt install ./DarkVault.deb) и DarkVault-Linux.tar.gz (распаковать, затем chmod +x ./DarkVault и ./DarkVault).
- Горячие клавиши: L — переключение языка (RU / EN), F11 или Alt+Enter — полный экран.
- Официальные ссылки:
  • Сайт и портал модов (.py): ${LINKS.site}
  • Страница на itch.io: ${LINKS.itch}
  • Репозиторий GitHub: ${LINKS.github}
  • Telegram-канал: ${LINKS.channel}
  • Группа ВКонтакте: ${cfg.vkGroupUrl}

Если пользователь хочет сообщить о баге или предложить идею, посоветуй нажать кнопку «Баг или идея», чтобы сообщение сразу попало разработчику.`;
}

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
}

function textResponse(body, status = 200) {
  return new Response(String(body), {
    status,
    headers: { "Content-Type": "text/plain; charset=utf-8" },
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

function randomVkInt() {
  const arr = new Uint32Array(1);
  crypto.getRandomValues(arr);
  return (arr[0] & 0x7fffffff) || 1;
}

export function splitMessage(text, maxLen = VK_CHUNK_LIMIT) {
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

function mainVkKeyboard() {
  return JSON.stringify({
    one_time: false,
    buttons: [
      [
        {
          action: { type: "text", label: BTN.DOWNLOAD, payload: JSON.stringify({ cmd: "download" }) },
          color: "primary",
        },
        {
          action: { type: "text", label: BTN.SITE_MODS, payload: JSON.stringify({ cmd: "site" }) },
          color: "secondary",
        },
      ],
      [
        {
          action: { type: "text", label: BTN.BUG_IDEA, payload: JSON.stringify({ cmd: "feedback" }) },
          color: "negative",
        },
        {
          action: { type: "text", label: BTN.ABOUT, payload: JSON.stringify({ cmd: "about" }) },
          color: "secondary",
        },
      ],
    ],
  });
}

function cancelVkKeyboard() {
  return JSON.stringify({
    one_time: false,
    buttons: [
      [
        {
          action: { type: "text", label: BTN.CANCEL, payload: JSON.stringify({ cmd: "cancel" }) },
          color: "secondary",
        },
      ],
    ],
  });
}

function getMainMenuText(firstName = "") {
  const greet = firstName ? `Привет, ${firstName}!` : "Привет!";
  return (
    `🕯 ${greet}\n` +
    `Я бот-ассистент и поддержки DARKVAULT («Подземелье Тьмы»).\n\n` +
    `Выберите раздел на клавиатуре ниже или просто задайте вопрос об игре сообщением:`
  );
}

function getDownloadText() {
  return (
    `⬇️ СКАЧАТЬ И ЗАПУСК DARKVAULT\n\n` +
    `Официальные ссылки:\n` +
    `• itch.io: ${LINKS.itch}\n` +
    `• Сайт и сборки: ${LINKS.site}\n` +
    `• GitHub Releases: ${LINKS.releases}\n\n` +
    `📱 Android (DarkVault.apk)\n` +
    `Скачайте DarkVault.apk прямо на телефон и подтвердите установку (если нужно, разрешите установку из неизвестных источников).\n\n` +
    `🪟 Windows (DarkVault.exe)\n` +
    `Скачайте DarkVault.exe и запустите. При предупреждении SmartScreen нажмите «Подробнее» → «Выполнить в любом случае».\n\n` +
    `🐧 Linux (AppImage / .deb / .tar.gz)\n` +
    `• AppImage: chmod +x DarkVault-x86_64.AppImage && ./DarkVault-x86_64.AppImage\n` +
    `• Ubuntu / Debian (.deb): sudo apt install ./DarkVault.deb\n` +
    `• Архив DarkVault-Linux.tar.gz: распакуйте и выполните:\n` +
    `chmod +x ./DarkVault && ./DarkVault\n\n` +
    `⌨️ Горячие клавиши в игре:\n` +
    `• L — переключение языка (RU / EN)\n` +
    `• F11 или Alt+Enter — полный экран`
  );
}

function getSiteModsText(cfg) {
  return (
    `🌐 САЙТ, МОДЫ И ССЫЛКИ DARKVAULT\n\n` +
    `• Сайт и портал модов: ${LINKS.site}\n` +
    `Здесь можно скачать актуальные версии, открыть встроенный редактор .py-модов, создать анкету и забрать готовые модификации.\n\n` +
    `• itch.io: ${LINKS.itch}\n` +
    `• GitHub: ${LINKS.github}\n` +
    `• Telegram-канал: ${LINKS.channel}\n` +
    `• Сообщество ВК: ${cfg.vkGroupUrl}\n\n` +
    `Чтобы подключить мод, скачайте .py-скрипт и поместите его в папку community_mods.`
  );
}

function getAboutText(cfg) {
  return (
    `🗝 О ПРОЕКТЕ DARKVAULT («Подземелье Тьмы»)\n\n` +
    `DARKVAULT — процедурный монохромный нуар-рогалик на Python (Pygame + Pillow).\n\n` +
    `⚙️ Всё генерируется кодом на лету:\n` +
    `Графика, 2D-освещение с конусом фонаря и звук (волновой синтез) создаются алгоритмами без внешних спрайтов и аудиофайлов.\n\n` +
    `📦 Контент игры:\n` +
    `• 22 героя и 123 артефакта\n` +
    `• 66 боссов и 23 типа врагов\n` +
    `• 7 режимов игры\n` +
    `• Редактор комнат, консоль разработчика и лор из 12 глав\n\n` +
    `Сайт: ${LINKS.site}\n` +
    `GitHub: ${LINKS.github}\n` +
    `Группа ВК: ${cfg.vkGroupUrl}`
  );
}

function getFeedbackPromptText() {
  return (
    `🐞 БАГ ИЛИ ИДЕЯ ДЛЯ DARKVAULT\n\n` +
    `Напишите следующим сообщением описание бага или вашу идею. Можно приложить скриншоты или файлы — я зафиксирую платформу, количество вложений и передам всё разработчику.\n\n` +
    `Укажите, пожалуйста, на какой системе играете (Android / Windows / Linux).\n` +
    `Для отмены отправьте /cancel или нажмите «${BTN.CANCEL}».`
  );
}

async function getUserState(env, userId) {
  const key = `vk:state:${userId}`;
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
  const key = `vk:state:${userId}`;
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
  const key = `vk:state:${userId}`;
  if (env.BOT_KV) {
    await env.BOT_KV.delete(key);
  }
  memoryState.delete(key);
}

async function isDuplicateEvent(env, eventId) {
  if (!eventId) return false;
  const key = `vk:dedup:${eventId}`;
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

function isVkAdmin(cfg, userId, peerId) {
  return cfg.adminIds.includes(String(userId)) || cfg.adminIds.includes(String(peerId));
}

function detectGamePlatformFromText(text) {
  const low = String(text || "").toLowerCase();
  const hits = [];
  if (/\b(android|apk|андроид|телефон|samsung|xiaomi|redmi|poco)\b/i.test(low)) hits.push("Android");
  if (/\b(windows|win10|win11|exe|виндовс|винда|пк)\b/i.test(low)) hits.push("Windows");
  if (/\b(linux|ubuntu|debian|arch|appimage|tar\.gz|линукс|hyprland)\b/i.test(low)) hits.push("Linux");
  return hits.length > 0 ? hits.join(", ") : "не указана в тексте";
}

function inspectVkAttachments(msg) {
  const atts = Array.isArray(msg.attachments) ? msg.attachments : [];
  if (atts.length === 0) {
    return { count: 0, summary: "0", forwardTokens: [] };
  }
  const typeLabels = {
    photo: "фото",
    video: "видео",
    audio: "аудио",
    doc: "документ",
    wall: "запись",
    audio_message: "голосовое",
    sticker: "стикер",
  };
  const types = [];
  const forwardTokens = [];
  for (const att of atts) {
    const t = String(att?.type || "вложение");
    types.push(typeLabels[t] || t);
    const media = att?.[t];
    if (
      (t === "photo" || t === "doc" || t === "video" || t === "audio" || t === "wall") &&
      media?.owner_id &&
      media?.id
    ) {
      const accessKey = media.access_key ? `_${media.access_key}` : "";
      forwardTokens.push(`${t}${media.owner_id}_${media.id}${accessKey}`);
    }
  }
  return {
    count: atts.length,
    summary: `${atts.length} (${types.join(", ")})`,
    forwardTokens: forwardTokens.slice(0, 10),
  };
}

async function callVkApi(cfg, method, params = {}) {
  if (!cfg.vkGroupToken) {
    throw new Error("Missing VK_GROUP_TOKEN secret");
  }
  const body = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== "") {
      body.set(k, String(v));
    }
  }
  body.set("access_token", cfg.vkGroupToken);
  body.set("v", VK_API_VERSION);

  const res = await fetch(`https://api.vk.com/method/${encodeURIComponent(method)}`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: body.toString(),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.error) {
    console.error(`VK API ${method} error:`, JSON.stringify(data.error || res.status).slice(0, 300));
  }
  return data;
}

async function getVkUserProfile(cfg, userId) {
  if (!userId || Number(userId) <= 0 || !cfg.vkGroupToken) {
    return { fullName: `id${userId}`, firstName: "" };
  }
  try {
    const data = await callVkApi(cfg, "users.get", { user_ids: String(userId) });
    const user = Array.isArray(data?.response) ? data.response[0] : null;
    if (!user) return { fullName: `id${userId}`, firstName: "" };
    const fullName = [user.first_name, user.last_name].filter(Boolean).join(" ") || `id${userId}`;
    return { fullName, firstName: user.first_name || "" };
  } catch (_) {
    return { fullName: `id${userId}`, firstName: "" };
  }
}

async function sendVkMessage(cfg, peerId, text, options = {}) {
  const chunks = splitMessage(text, VK_CHUNK_LIMIT);
  for (let i = 0; i < chunks.length; i += 1) {
    const isLast = i === chunks.length - 1;
    const params = {
      peer_id: String(peerId),
      random_id: randomVkInt(),
      message: chunks[i],
      dont_parse_links: 1,
    };
    if (isLast && options.keyboard) {
      params.keyboard = options.keyboard;
    }
    if (i === 0 && Array.isArray(options.attachmentTokens) && options.attachmentTokens.length > 0) {
      params.attachment = options.attachmentTokens.join(",");
    }
    await callVkApi(cfg, "messages.send", params);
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

function normalizeVkAction(rawText, rawPayload) {
  if (rawPayload) {
    try {
      const parsed = typeof rawPayload === "string" ? JSON.parse(rawPayload) : rawPayload;
      if (parsed?.cmd) return String(parsed.cmd);
      if (parsed?.command === "start") return "menu";
    } catch (_) {}
  }

  const text = String(rawText || "").trim();
  const low = text.toLowerCase();
  if (
    low === "начать" ||
    low === "старт" ||
    low === "/start" ||
    low === "/menu" ||
    low === "меню" ||
    low === "главное меню"
  ) {
    return "menu";
  }
  if (low === "/cancel" || low === "отмена" || low === BTN.CANCEL.toLowerCase()) {
    return "cancel";
  }
  if (text === BTN.DOWNLOAD || low === "/download" || low === "скачать" || low === "скачать и запуск") {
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

async function handleAction(env, cfg, peerId, userId, action) {
  if (action === "menu") {
    await clearUserState(env, userId);
    const profile = await getVkUserProfile(cfg, userId);
    await sendVkMessage(cfg, peerId, getMainMenuText(profile.firstName), {
      keyboard: mainVkKeyboard(),
    });
    return;
  }
  if (action === "cancel") {
    const prev = await getUserState(env, userId);
    await clearUserState(env, userId);
    const msg = prev
      ? "Отправка обращения отменена. Возвращаю главное меню."
      : "Вы в главном меню DARKVAULT.";
    await sendVkMessage(cfg, peerId, msg, { keyboard: mainVkKeyboard() });
    return;
  }
  if (action === "download") {
    await clearUserState(env, userId);
    await sendVkMessage(cfg, peerId, getDownloadText(), { keyboard: mainVkKeyboard() });
    return;
  }
  if (action === "site") {
    await clearUserState(env, userId);
    await sendVkMessage(cfg, peerId, getSiteModsText(cfg), { keyboard: mainVkKeyboard() });
    return;
  }
  if (action === "about") {
    await clearUserState(env, userId);
    await sendVkMessage(cfg, peerId, getAboutText(cfg), { keyboard: mainVkKeyboard() });
    return;
  }
  if (action === "feedback") {
    await setUserState(env, userId, { mode: "awaiting_feedback", createdAt: Date.now() });
    await sendVkMessage(cfg, peerId, getFeedbackPromptText(), { keyboard: cancelVkKeyboard() });
  }
}

async function handleFeedbackSubmission(env, cfg, msg, userId, peerId) {
  const profile = await getVkUserProfile(cfg, userId);
  const bodyText = String(msg.text || "").trim();
  const attachments = inspectVkAttachments(msg);
  const osGuess = detectGamePlatformFromText(bodyText);
  const moderationLine = cfg.requireModeration
    ? `• Модерация: Требуется проверка модератором (BOT_REQUIRE_MODERATION=true)\n`
    : `• Модерация: Без премодерации\n`;

  const adminReport =
    `📩 НОВОЕ ОБРАЩЕНИЕ ПО DARKVAULT (ВКонтакте)\n` +
    `• Отправитель: ${profile.fullName}\n` +
    `• Профиль ВК: https://vk.com/id${userId}\n` +
    `• ID диалога (peer_id): ${peerId}\n` +
    `• Платформа мессенджера: ВКонтакте (группа ${cfg.vkGroupId})\n` +
    `• Упомянутая ОС: ${osGuess}\n` +
    `• Вложений: ${attachments.summary}\n` +
    moderationLine +
    `\n💬 Сообщение:\n${bodyText || "(без текста — отправлено только вложение)"}\n\n` +
    `Ответить игроку: /reply ${peerId} <текст ответа>`;

  for (const adminId of cfg.adminIds) {
    await sendVkMessage(cfg, adminId, adminReport, {
      attachmentTokens: attachments.forwardTokens,
    });
  }

  await clearUserState(env, userId);
  const userConfirm = cfg.requireModeration
    ? "✅ Спасибо! Обращение отправлено на модерацию администратору. После проверки ответ придёт прямо сюда."
    : "✅ Спасибо! Сообщение и вложения переданы администратору. Возвращаю главное меню.";

  await sendVkMessage(cfg, peerId, userConfirm, { keyboard: mainVkKeyboard() });
}

async function processVkEvent(env, cfg, event) {
  if (!event || typeof event !== "object") return;
  if (await isDuplicateEvent(env, event.event_id)) return;

  if (event.type === "message_event") {
    const obj = event.object || {};
    const peerId = String(obj.peer_id || obj.user_id || "");
    const userId = String(obj.user_id || peerId);
    if (obj.event_id && cfg.vkGroupToken) {
      await callVkApi(cfg, "messages.sendMessageEventAnswer", {
        event_id: obj.event_id,
        user_id: userId,
        peer_id: peerId,
      });
    }
    const action = normalizeVkAction("", obj.payload);
    if (action && peerId) {
      await handleAction(env, cfg, peerId, userId, action);
    }
    return;
  }

  if (event.type !== "message_new") return;

  const msg = event.object?.message || event.object || {};
  const peerId = String(msg.peer_id || msg.from_id || "");
  const userId = String(msg.from_id || peerId);
  if (!peerId || msg.out === 1 || Number(userId) <= 0) return;

  const rawText = String(msg.text || "").trim();

  // Команда администратора: /reply <peer_id> <текст>
  if (rawText.startsWith("/reply ") && isVkAdmin(cfg, userId, peerId)) {
    const match = rawText.match(/^\/reply\s+(\d+)\s+([\s\S]+)$/);
    if (!match) {
      await sendVkMessage(cfg, peerId, "Формат: /reply <user_id> <текст ответа>");
      return;
    }
    const [, targetPeerId, replyBody] = match;
    await sendVkMessage(
      cfg,
      targetPeerId,
      `💬 Ответ разработчика DARKVAULT:\n\n${replyBody.trim()}`,
      { keyboard: mainVkKeyboard() }
    );
    await sendVkMessage(cfg, peerId, `✅ Ответ отправлен пользователю ${targetPeerId}.`);
    return;
  }

  const action = normalizeVkAction(rawText, msg.payload);
  if (action) {
    await handleAction(env, cfg, peerId, userId, action);
    return;
  }

  const state = await getUserState(env, userId);
  if (state?.mode === "awaiting_feedback") {
    await handleFeedbackSubmission(env, cfg, msg, userId, peerId);
    return;
  }

  if (rawText) {
    const aiAnswer = await askGeminiAssistant(cfg, rawText);
    if (aiAnswer) {
      await sendVkMessage(cfg, peerId, aiAnswer, { keyboard: mainVkKeyboard() });
      return;
    }
  }

  const fallbackText = cfg.geminiApiKey
    ? `Сейчас ИИ-ассистент временно недоступен. Выберите нужный раздел в меню или нажмите «${BTN.BUG_IDEA}», чтобы написать разработчику.`
    : `Я помогу скачать DARKVAULT, найти моды или связаться с разработчиком.\n\nВоспользуйтесь кнопками меню или нажмите «${BTN.BUG_IDEA}», чтобы описать проблему или идею.`;
  await sendVkMessage(cfg, peerId, fallbackText, { keyboard: mainVkKeyboard() });
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const cfg = resolveVkWorkerConfig(env);

    if (request.method === "GET") {
      return jsonResponse({
        ok: true,
        service: "darkvault-vk-worker",
        groupId: cfg.vkGroupId,
        groupUrl: cfg.vkGroupUrl,
        kvEnabled: Boolean(env.BOT_KV),
        geminiEnabled: Boolean(cfg.geminiApiKey),
        requireModeration: cfg.requireModeration,
        path: url.pathname,
      });
    }

    if (request.method !== "POST") {
      return textResponse("Method Not Allowed", 405);
    }

    let event;
    try {
      event = await request.json();
    } catch (_) {
      return textResponse("Bad Request", 400);
    }

    if (event?.type === "confirmation") {
      if (cfg.vkGroupId && event.group_id !== undefined && String(event.group_id) !== cfg.vkGroupId) {
        return textResponse("invalid group_id", 403);
      }
      if (cfg.vkSecret && typeof event.secret === "string" && !timingSafeEqual(event.secret, cfg.vkSecret)) {
        return textResponse("forbidden", 403);
      }
      return textResponse(cfg.vkConfirmation, 200);
    }

    if (cfg.vkSecret && !timingSafeEqual(String(event?.secret || ""), cfg.vkSecret)) {
      return textResponse("forbidden", 403);
    }

    const work = processVkEvent(env, cfg, event).catch((err) => {
      console.error("VK Worker unhandled error:", err instanceof Error ? err.message : String(err));
    });

    if (ctx && typeof ctx.waitUntil === "function") {
      ctx.waitUntil(work);
    } else {
      await work;
    }

    return textResponse("ok", 200);
  },
};
