/**
 * DARKVAULT («Подземелье Тьмы») — конфигурация и общие утилиты Telegram-бота.
 */

export const DEFAULTS = Object.freeze({
  BOT_USERNAME: "darkvault_assistant_bot",
  WEBHOOK_URL: "https://darkvaultassistantbot.maksimpoliebko100.workers.dev/",
  ADMIN_ID: "7119488676",
  VK_GROUP_ID: "243946710",
  VK_GROUP_URL: "https://vk.com/club243946710",
  GEMINI_MODEL: "gemini-4-hydrogen",
  REQUIRE_MODERATION: false,
});

export const LINKS = Object.freeze({
  itch: "https://maksim426.itch.io/darkvault-game",
  site: "https://darkvault-1.ai.studio/",
  github: "https://github.com/Maksim426/DARKVAULT-GAME",
  releases: "https://github.com/Maksim426/DARKVAULT-GAME/releases/latest",
  vk: "https://vk.com/club243946710",
  channel: "https://t.me/darkvault_game",
});

export const BTN = Object.freeze({
  DOWNLOAD: "Скачать и запуск",
  SITE_MODS: "Сайт и моды",
  BUG_IDEA: "Баг или идея",
  ASK_QUESTION: "Задать вопрос",
  ABOUT: "О проекте",
  CANCEL: "Отмена",
});

export const TELEGRAM_CHUNK_LIMIT = 3900;
export const TELEGRAM_CAPTION_LIMIT = 1024;
export const WARN_LIMIT = 3;
export const AUTO_MUTE_SECONDS = 24 * 3600;
export const REP_COOLDOWN_SECONDS = 300; // 5 минут между +1 от одного и того же пользователя

export function readFirst(env, keys, fallback = "") {
  for (const k of keys) {
    const val = env?.[k];
    if (val !== undefined && val !== null && String(val).trim() !== "") {
      return String(val).trim();
    }
  }
  return fallback;
}

export function parseBool(value, fallback = false) {
  if (value === undefined || value === null || String(value).trim() === "") return fallback;
  const norm = String(value).trim().toLowerCase();
  if (norm === "true" || norm === "1" || norm === "yes" || norm === "on") return true;
  if (norm === "false" || norm === "0" || norm === "no" || norm === "off") return false;
  return fallback;
}

export function normalizeChatOrChannelId(raw) {
  const val = String(raw || "").trim();
  if (!val) return "";
  if (/^@[a-zA-Z0-9_]{4,64}$/.test(val)) return val;
  if (/^-?\d{4,20}$/.test(val)) return val;
  const tme = val.match(/^https?:\/\/t\.me\/([a-zA-Z0-9_]{4,64})\/?$/i);
  if (tme) return `@${tme[1]}`;
  return "";
}

export function parseTopicId(raw) {
  const s = String(raw ?? "").trim();
  if (!/^\d{1,15}$/.test(s)) return null;
  const n = Number(s);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

export function resolveTgWorkerConfig(env = {}) {
  const botToken = readFirst(env, ["TELEGRAM_BOT_TOKEN", "BOT_TOKEN"], "");
  const tokenIdMatch = botToken.match(/^(\d{5,20}):/);
  const botId = tokenIdMatch ? tokenIdMatch[1] : "";

  const rawUsername = readFirst(env, ["TELEGRAM_BOT_USERNAME"], DEFAULTS.BOT_USERNAME).replace(/^@+/, "");
  const botUsername = /^[a-zA-Z0-9_]{3,64}$/.test(rawUsername) ? rawUsername : DEFAULTS.BOT_USERNAME;

  const rawWebhookUrl = readFirst(env, ["TELEGRAM_WEBHOOK_URL"], DEFAULTS.WEBHOOK_URL);
  let webhookUrl = DEFAULTS.WEBHOOK_URL;
  try {
    const parsed = new URL(rawWebhookUrl);
    if (parsed.protocol === "https:") webhookUrl = parsed.toString();
  } catch (_) {}

  const webhookSecret = readFirst(env, ["WEBHOOK_SECRET", "TELEGRAM_WEBHOOK_SECRET"], "");
  const adminRaw = readFirst(
    env,
    ["TELEGRAM_ADMIN_ID", "TELEGRAM_ADMIN_CHAT_ID", "ADMIN_ID"],
    DEFAULTS.ADMIN_ID
  );
  const adminIds = adminRaw
    .split(",")
    .map((s) => s.trim())
    .filter((s) => /^-?\d{4,20}$/.test(s));

  const channelId = normalizeChatOrChannelId(readFirst(env, ["TELEGRAM_CHANNEL_ID"], ""));
  const groupId = normalizeChatOrChannelId(readFirst(env, ["TELEGRAM_GROUP_ID"], ""));
  const updatesTopicId = parseTopicId(readFirst(env, ["TELEGRAM_UPDATES_TOPIC_ID"], ""));

  const vkGroupId = readFirst(env, ["VK_GROUP_ID"], DEFAULTS.VK_GROUP_ID).replace(/^-/, "");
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
    botId,
    botUsername,
    webhookUrl,
    webhookSecret,
    adminIds,
    channelId,
    channelUrl,
    groupId,
    updatesTopicId,
    vkGroupId,
    vkGroupUrl,
    requireModeration,
    geminiApiKey,
    geminiModel,
  };
}

export function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
}

export function timingSafeEqual(a, b) {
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

export function isSafePublicHttpsUrl(rawUrl) {
  try {
    const u = new URL(String(rawUrl || "").trim());
    if (u.protocol !== "https:") return false;
    const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, "");
    if (!host) return false;
    if (
      host === "localhost" ||
      host.endsWith(".localhost") ||
      host.endsWith(".local") ||
      host.endsWith(".internal")
    ) {
      return false;
    }
    if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) {
      const parts = host.split(".").map(Number);
      if (parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return false;
      const [a, b] = parts;
      if (a === 0 || a === 10 || a === 127) return false;
      if (a === 169 && b === 254) return false;
      if (a === 172 && b >= 16 && b <= 31) return false;
      if (a === 192 && b === 168) return false;
      if (a === 100 && b >= 64 && b <= 127) return false;
    }
    if (host.includes(":")) {
      const norm = host.toLowerCase();
      if (norm === "::1" || norm === "::" || norm.startsWith("fe80:") || norm.startsWith("fc") || norm.startsWith("fd")) {
        return false;
      }
    }
    return true;
  } catch (_) {
    return false;
  }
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

export function isAdminUser(cfg, userId, chatId = "") {
  const u = String(userId || "").trim();
  const c = String(chatId || "").trim();
  return Boolean((u && cfg.adminIds.includes(u)) || (c && cfg.adminIds.includes(c)));
}

export function formatUserDisplayName(user) {
  if (!user || typeof user !== "object") return "Игрок";
  const full = [user.first_name, user.last_name].filter(Boolean).join(" ").trim();
  if (full) return full;
  if (user.username) return `@${user.username}`;
  return user.id ? `ID ${user.id}` : "Игрок";
}
