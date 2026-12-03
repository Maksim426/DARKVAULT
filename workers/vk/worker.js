/**
 * DARKVAULT («Подземелье Тьмы») — ВКонтакте Callback API Worker (Cloudflare Workers, ES Module)
 *
 * Переменные окружения и секреты:
 * - VK_GROUP_TOKEN  (секрет, обязательный) — ключ доступа сообщества с правами messages
 * - VK_SECRET       (секрет, обязательный при включённом Secret Key в Callback API)
 * - VK_GROUP_ID     (переменная, по умолчанию "243946710") — ID сообщества ВК
 * - VK_CONFIRMATION (переменная, по умолчанию "0375280e") — строка подтверждения сервера Callback API
 * - ADMIN_VK_ID     (переменная, по умолчанию "886852151") — VK user ID администратора (можно через запятую)
 * - GEMINI_API_KEY  (секрет, опционально) — ключ Gemini API для свободных вопросов по игре
 * - GEMINI_MODEL    (переменная, опционально) — по умолчанию "gemini-4-hydrogen"
 * - BOT_KV          (KV namespace binding, опционально) — хранение состояния обратной связи с TTL и дедупликация event_id
 */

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

const DEFAULT_VK_GROUP_ID = "243946710";
const DEFAULT_VK_CONFIRMATION = "0375280e";
const DEFAULT_ADMIN_VK_ID = "886852151";
const VK_API_VERSION = "5.199";
const FEEDBACK_TTL_SECONDS = 1800; // 30 минут
const DEDUP_TTL_SECONDS = 300;
const VK_CHUNK_LIMIT = 3800;
const DEFAULT_GEMINI_MODEL = "gemini-4-hydrogen";

const memoryState = new Map();
const memoryDedup = new Map();

const DARKVAULT_SYSTEM_PROMPT = `Ты официальный бот-ассистент и помощник поддержки инди-игры DARKVAULT («Подземелье Тьмы») в сообществе ВКонтакте.
Отвечай на русском языке, кратко, чётко, дружелюбно и в лёгкой нуарной стилистике. Не придумывай несуществующие факты или секреты разработки.

Точные факты о DARKVAULT («Подземелье Тьмы»):
- Жанр и движок: процедурный монохромный нуар-рогалик на Python (Pygame + Pillow).
- Особенность: вся графика, 2D-освещение с конусом фонаря и звук (волновой синтез PCM) генерируются кодом на лету — без внешних спрайтов и аудиофайлов.
- Контент: 22 героя, 123 артефакта, 66 боссов, 23 типа врагов, 7 режимов игры, встроенный редактор комнат, консоль разработчика и лор из 12 глав.
- Платформы:
  1) Android: DarkVault.apk (прямая установка на телефон, без ПК; широкое сенсорное мультитач-управление).
  2) Windows: DarkVault.exe (портативный запуск; при срабатывании SmartScreen — «Подробнее» → «Выполнить в любом случае»).
  3) Linux: DarkVault-Linux.tar.gz (распаковать, затем chmod +x ./DarkVault и ./DarkVault; также доступны AppImage и .deb).
- Горячие клавиши: L — переключение языка (RU / EN), F11 или Alt+Enter — полный экран.
- Официальные ссылки:
  • Сайт и портал модов (.py): ${LINKS.site}
  • Страница на itch.io: ${LINKS.itch}
  • Репозиторий GitHub: ${LINKS.github}
  • Группа ВКонтакте: ${LINKS.vk}

Если пользователь хочет сообщить о баге или предложить идею, посоветуй нажать кнопку «Баг или идея», чтобы сообщение сразу попало разработчику.`;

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
    `🐧 Linux (DarkVault-Linux.tar.gz)\n` +
    `Распакуйте DarkVault-Linux.tar.gz, затем выполните в терминале:\n` +
    `chmod +x ./DarkVault\n` +
    `./DarkVault\n\n` +
    `⌨️ Горячие клавиши в игре:\n` +
    `• L — переключение языка (RU / EN)\n` +
    `• F11 или Alt+Enter — полный экран`
  );
}

function getSiteModsText() {
  return (
    `🌐 САЙТ, МОДЫ И ССЫЛКИ DARKVAULT\n\n` +
    `• Сайт и портал модов: ${LINKS.site}\n` +
    `Здесь можно скачать актуальные версии, открыть встроенный редактор .py-модов, создать анкету и забрать готовые модификации.\n\n` +
    `• itch.io: ${LINKS.itch}\n` +
    `• GitHub: ${LINKS.github}\n` +
    `• Сообщество ВК: ${LINKS.vk}\n\n` +
    `Чтобы подключить мод, скачайте .py-скрипт и поместите его в папку community_mods.`
  );
}

function getAboutText() {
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
    `GitHub: ${LINKS.github}\n` +
    `Группа ВК: ${LINKS.vk}`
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

function getVkAdminIds(env) {
  const raw = String(env.ADMIN_VK_ID || DEFAULT_ADMIN_VK_ID);
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

function isVkAdmin(env, userId, peerId) {
  const admins = getVkAdminIds(env);
  return admins.includes(String(userId)) || admins.includes(String(peerId));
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

async function callVkApi(env, method, params = {}) {
  const token = env.VK_GROUP_TOKEN;
  if (!token) {
    throw new Error("Missing VK_GROUP_TOKEN secret");
  }
  const body = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== "") {
      body.set(k, String(v));
    }
  }
  body.set("access_token", token);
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

async function getVkUserProfile(env, userId) {
  if (!userId || Number(userId) <= 0 || !env.VK_GROUP_TOKEN) {
    return { fullName: `id${userId}`, firstName: "" };
  }
  try {
    const data = await callVkApi(env, "users.get", { user_ids: String(userId) });
    const user = Array.isArray(data?.response) ? data.response[0] : null;
    if (!user) return { fullName: `id${userId}`, firstName: "" };
    const fullName = [user.first_name, user.last_name].filter(Boolean).join(" ") || `id${userId}`;
    return { fullName, firstName: user.first_name || "" };
  } catch (_) {
    return { fullName: `id${userId}`, firstName: "" };
  }
}

async function sendVkMessage(env, peerId, text, options = {}) {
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
    await callVkApi(env, "messages.send", params);
  }
}

async function askGeminiAssistant(env, userText) {
  const apiKey = String(env.GEMINI_API_KEY || "").trim();
  if (!apiKey) return null;

  const rawModel = String(env.GEMINI_MODEL || DEFAULT_GEMINI_MODEL).trim();
  const model = /^[a-zA-Z0-9._-]{3,80}$/.test(rawModel) ? rawModel : DEFAULT_GEMINI_MODEL;
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    const res = await fetch(endpoint, {
      method: "POST",
      signal: controller.signal,
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": apiKey,
        "User-Agent": "aistudio-build",
      },
      body: JSON.stringify({
        systemInstruction: {
          parts: [{ text: DARKVAULT_SYSTEM_PROMPT }],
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
      console.error(`Gemini API error (${res.status}):`, errBody.slice(0, 300));
      return null;
    }

    const data = await res.json();
    const parts = data?.candidates?.[0]?.content?.parts;
    if (!Array.isArray(parts)) return null;
    const answer = parts
      .map((p) => (typeof p?.text === "string" ? p.text : ""))
      .join("")
      .trim();
    return answer || null;
  } catch (err) {
    console.error("Gemini fetch error:", err instanceof Error ? err.message : String(err));
    return null;
  } finally {
    clearTimeout(timer);
  }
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

async function handleAction(env, peerId, userId, action) {
  if (action === "menu") {
    await clearUserState(env, userId);
    const profile = await getVkUserProfile(env, userId);
    await sendVkMessage(env, peerId, getMainMenuText(profile.firstName), {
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
    await sendVkMessage(env, peerId, msg, { keyboard: mainVkKeyboard() });
    return;
  }
  if (action === "download") {
    await clearUserState(env, userId);
    await sendVkMessage(env, peerId, getDownloadText(), { keyboard: mainVkKeyboard() });
    return;
  }
  if (action === "site") {
    await clearUserState(env, userId);
    await sendVkMessage(env, peerId, getSiteModsText(), { keyboard: mainVkKeyboard() });
    return;
  }
  if (action === "about") {
    await clearUserState(env, userId);
    await sendVkMessage(env, peerId, getAboutText(), { keyboard: mainVkKeyboard() });
    return;
  }
  if (action === "feedback") {
    await setUserState(env, userId, { mode: "awaiting_feedback", createdAt: Date.now() });
    await sendVkMessage(env, peerId, getFeedbackPromptText(), { keyboard: cancelVkKeyboard() });
  }
}

async function handleFeedbackSubmission(env, msg, userId, peerId) {
  const profile = await getVkUserProfile(env, userId);
  const bodyText = String(msg.text || "").trim();
  const attachments = inspectVkAttachments(msg);
  const osGuess = detectGamePlatformFromText(bodyText);

  const adminReport =
    `📩 НОВОЕ ОБРАЩЕНИЕ ПО DARKVAULT (ВКонтакте)\n` +
    `• Отправитель: ${profile.fullName}\n` +
    `• Профиль ВК: https://vk.com/id${userId}\n` +
    `• ID диалога (peer_id): ${peerId}\n` +
    `• Платформа мессенджера: ВКонтакте (группа ${env.VK_GROUP_ID || DEFAULT_VK_GROUP_ID})\n` +
    `• Упомянутая ОС: ${osGuess}\n` +
    `• Вложений: ${attachments.summary}\n\n` +
    `💬 Сообщение:\n${bodyText || "(без текста — отправлено только вложение)"}\n\n` +
    `Ответить игроку: /reply ${peerId} <текст ответа>`;

  const admins = getVkAdminIds(env);
  for (const adminId of admins) {
    await sendVkMessage(env, adminId, adminReport, {
      attachmentTokens: attachments.forwardTokens,
    });
  }

  await clearUserState(env, userId);
  await sendVkMessage(
    env,
    peerId,
    "✅ Спасибо! Сообщение и вложения переданы администратору. Возвращаю главное меню.",
    { keyboard: mainVkKeyboard() }
  );
}

async function processVkEvent(env, event) {
  if (!event || typeof event !== "object") return;
  if (await isDuplicateEvent(env, event.event_id)) return;

  if (event.type === "message_event") {
    const obj = event.object || {};
    const peerId = String(obj.peer_id || obj.user_id || "");
    const userId = String(obj.user_id || peerId);
    if (obj.event_id && env.VK_GROUP_TOKEN) {
      await callVkApi(env, "messages.sendMessageEventAnswer", {
        event_id: obj.event_id,
        user_id: userId,
        peer_id: peerId,
      });
    }
    const action = normalizeVkAction("", obj.payload);
    if (action && peerId) {
      await handleAction(env, peerId, userId, action);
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
  if (rawText.startsWith("/reply ") && isVkAdmin(env, userId, peerId)) {
    const match = rawText.match(/^\/reply\s+(\d+)\s+([\s\S]+)$/);
    if (!match) {
      await sendVkMessage(env, peerId, "Формат: /reply <user_id> <текст ответа>");
      return;
    }
    const [, targetPeerId, replyBody] = match;
    await sendVkMessage(
      env,
      targetPeerId,
      `💬 Ответ разработчика DARKVAULT:\n\n${replyBody.trim()}`,
      { keyboard: mainVkKeyboard() }
    );
    await sendVkMessage(env, peerId, `✅ Ответ отправлен пользователю ${targetPeerId}.`);
    return;
  }

  const action = normalizeVkAction(rawText, msg.payload);
  if (action) {
    await handleAction(env, peerId, userId, action);
    return;
  }

  const state = await getUserState(env, userId);
  if (state?.mode === "awaiting_feedback") {
    await handleFeedbackSubmission(env, msg, userId, peerId);
    return;
  }

  if (rawText) {
    const aiAnswer = await askGeminiAssistant(env, rawText);
    if (aiAnswer) {
      await sendVkMessage(env, peerId, aiAnswer, { keyboard: mainVkKeyboard() });
      return;
    }
  }

  const fallbackText = env.GEMINI_API_KEY
    ? `Сейчас ИИ-ассистент временно недоступен. Выберите нужный раздел в меню или нажмите «${BTN.BUG_IDEA}», чтобы написать разработчику.`
    : `Я помогу скачать DARKVAULT, найти моды или связаться с разработчиком.\n\nВоспользуйтесь кнопками меню или нажмите «${BTN.BUG_IDEA}», чтобы описать проблему или идею.`;
  await sendVkMessage(env, peerId, fallbackText, { keyboard: mainVkKeyboard() });
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (request.method === "GET") {
      return jsonResponse({
        ok: true,
        service: "darkvault-vk-worker",
        groupId: String(env.VK_GROUP_ID || DEFAULT_VK_GROUP_ID),
        kvEnabled: Boolean(env.BOT_KV),
        geminiEnabled: Boolean(env.GEMINI_API_KEY),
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

    const expectedGroupId = String(env.VK_GROUP_ID || DEFAULT_VK_GROUP_ID).trim();
    const expectedSecret = String(env.VK_SECRET || "");

    if (event?.type === "confirmation") {
      if (expectedGroupId && event.group_id !== undefined && String(event.group_id) !== expectedGroupId) {
        return textResponse("invalid group_id", 403);
      }
      if (expectedSecret && typeof event.secret === "string" && !timingSafeEqual(event.secret, expectedSecret)) {
        return textResponse("forbidden", 403);
      }
      return textResponse(String(env.VK_CONFIRMATION || DEFAULT_VK_CONFIRMATION), 200);
    }

    if (expectedSecret && !timingSafeEqual(String(event?.secret || ""), expectedSecret)) {
      return textResponse("forbidden", 403);
    }

    const work = processVkEvent(env, event).catch((err) => {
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
