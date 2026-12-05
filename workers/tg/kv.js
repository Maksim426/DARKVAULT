/**
 * DARKVAULT («Подземелье Тьмы») — работа с Cloudflare KV (и резервной памятью изолята).
 * Хранит: состояния диалогов, черновики /post, дедупликацию обновлений,
 * профили участников (варны, репутация, активность), индекс @username и кулдауны.
 */

import { REP_COOLDOWN_SECONDS } from "./config.js";

export const FEEDBACK_TTL_SECONDS = 1800; // 30 минут
export const POST_DRAFT_TTL_SECONDS = 3600; // 60 минут
export const DEDUP_TTL_SECONDS = 300;

const memoryKv = new Map();

async function kvGetJson(env, key) {
  if (env?.BOT_KV) {
    try {
      const raw = await env.BOT_KV.get(key);
      if (!raw) return null;
      return JSON.parse(raw);
    } catch (_) {
      return null;
    }
  }
  const entry = memoryKv.get(key);
  if (!entry) return null;
  if (entry.expiresAt && Date.now() > entry.expiresAt) {
    memoryKv.delete(key);
    return null;
  }
  try {
    return JSON.parse(entry.value);
  } catch (_) {
    return null;
  }
}

async function kvPutJson(env, key, value, expirationTtl = undefined) {
  const serialized = JSON.stringify(value);
  if (env?.BOT_KV) {
    const opts = expirationTtl ? { expirationTtl } : undefined;
    await env.BOT_KV.put(key, serialized, opts);
    return;
  }
  memoryKv.set(key, {
    value: serialized,
    expiresAt: expirationTtl ? Date.now() + expirationTtl * 1000 : null,
  });
}

async function kvDelete(env, key) {
  if (env?.BOT_KV) {
    await env.BOT_KV.delete(key);
  }
  memoryKv.delete(key);
}

async function kvListKeys(env, prefix) {
  if (env?.BOT_KV && typeof env.BOT_KV.list === "function") {
    const keys = [];
    let cursor;
    do {
      const res = await env.BOT_KV.list({ prefix, cursor });
      for (const item of res?.keys || []) {
        if (item?.name) keys.push(item.name);
      }
      cursor = res?.list_complete ? undefined : res?.cursor;
    } while (cursor);
    return keys;
  }
  const now = Date.now();
  const keys = [];
  for (const [k, entry] of memoryKv.entries()) {
    if (entry.expiresAt && now > entry.expiresAt) {
      memoryKv.delete(k);
      continue;
    }
    if (k.startsWith(prefix)) keys.push(k);
  }
  return keys;
}

// --- Состояния пользователей в ЛС ---

export async function getUserState(env, userId) {
  return kvGetJson(env, `tg:state:${userId}`);
}

export async function setUserState(env, userId, value, ttlSeconds = FEEDBACK_TTL_SECONDS) {
  await kvPutJson(env, `tg:state:${userId}`, value, ttlSeconds);
}

export async function clearUserState(env, userId) {
  await kvDelete(env, `tg:state:${userId}`);
}

// --- Дедупликация update_id ---

export async function isDuplicateUpdate(env, updateId) {
  if (updateId === undefined || updateId === null) return false;
  const key = `tg:dedup:${updateId}`;
  if (env?.BOT_KV) {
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
  for (const [k, entry] of memoryKv.entries()) {
    if (k.startsWith("tg:dedup:") && entry.expiresAt && entry.expiresAt <= now) {
      memoryKv.delete(k);
    }
  }
  if (memoryKv.has(key)) return true;
  memoryKv.set(key, { value: "1", expiresAt: now + DEDUP_TTL_SECONDS * 1000 });
  return false;
}

// --- Профили участников группы (варны, репутация, статистика) ---

export function createEmptyMemberProfile(userId, user = {}) {
  const now = Date.now();
  return {
    userId: String(userId),
    username: user?.username ? String(user.username) : "",
    firstName: user?.first_name ? String(user.first_name) : "",
    lastName: user?.last_name ? String(user.last_name) : "",
    reputation: 0,
    warns: [],
    totalWarns: 0,
    mutesCount: 0,
    bansCount: 0,
    messagesCount: 0,
    joinedAt: now,
    lastSeenAt: now,
  };
}

export async function getMemberProfile(env, chatId, userId) {
  const key = `tg:member:${chatId}:${userId}`;
  const data = await kvGetJson(env, key);
  if (!data || typeof data !== "object") return null;
  return {
    ...createEmptyMemberProfile(userId),
    ...data,
    warns: Array.isArray(data.warns) ? data.warns : [],
  };
}

export async function saveMemberProfile(env, chatId, profile) {
  const key = `tg:member:${chatId}:${profile.userId}`;
  await kvPutJson(env, key, profile);
  if (profile.username) {
    const cleanUsername = String(profile.username).replace(/^@+/, "").toLowerCase();
    if (cleanUsername) {
      await kvPutJson(env, `tg:username:${chatId}:${cleanUsername}`, {
        userId: String(profile.userId),
        username: profile.username,
        firstName: profile.firstName || "",
        lastName: profile.lastName || "",
      });
    }
  }
  return profile;
}

export async function touchMemberActivity(env, chatId, user, { incrementMessage = true } = {}) {
  if (!user?.id) return null;
  const userId = String(user.id);
  const existing = (await getMemberProfile(env, chatId, userId)) || createEmptyMemberProfile(userId, user);

  if (user.username !== undefined) existing.username = user.username || "";
  if (user.first_name !== undefined) existing.firstName = user.first_name || "";
  if (user.last_name !== undefined) existing.lastName = user.last_name || "";
  if (incrementMessage) {
    existing.messagesCount = Number(existing.messagesCount || 0) + 1;
  }
  existing.lastSeenAt = Date.now();

  await saveMemberProfile(env, chatId, existing);
  return existing;
}

export async function resolveUserByUsername(env, chatId, username) {
  const clean = String(username || "").replace(/^@+/, "").trim().toLowerCase();
  if (!clean) return null;
  return kvGetJson(env, `tg:username:${chatId}:${clean}`);
}

// --- Кулдаун репутации (+ / спасибо) ---

export async function isRepOnCooldown(env, chatId, fromUserId, targetUserId) {
  const key = `tg:rep_cd:${chatId}:${fromUserId}:${targetUserId}`;
  const data = await kvGetJson(env, key);
  if (!data) return false;
  if (data.expiresAt && Date.now() > data.expiresAt) {
    await kvDelete(env, key);
    return false;
  }
  return true;
}

export async function setRepCooldown(env, chatId, fromUserId, targetUserId, ttlSeconds = REP_COOLDOWN_SECONDS) {
  const key = `tg:rep_cd:${chatId}:${fromUserId}:${targetUserId}`;
  await kvPutJson(env, key, { at: Date.now(), expiresAt: Date.now() + ttlSeconds * 1000 }, ttlSeconds);
}

// --- Статистика чата ---

export async function incrementChatStat(env, chatId, field, delta = 1) {
  const key = `tg:chat_stats:${chatId}`;
  const stats = (await kvGetJson(env, key)) || {
    messages: 0,
    warns: 0,
    mutes: 0,
    bans: 0,
    updatesPublished: 0,
  };
  stats[field] = Number(stats[field] || 0) + delta;
  stats.updatedAt = Date.now();
  await kvPutJson(env, key, stats);
  return stats;
}

// --- Черновики /post для админа (с поддержкой альбомов media_group_id без гонок) ---

function canUseKvList(env) {
  return !env?.BOT_KV || typeof env.BOT_KV.list === "function";
}

export async function savePostDraftPart(env, userId, { text = "", photo = null, messageId = 0 } = {}) {
  const cleanText = String(text || "").trim();

  if (canUseKvList(env)) {
    if (cleanText) {
      await kvPutJson(env, `tg:post_text:${userId}`, { text: cleanText, updatedAt: Date.now() }, POST_DRAFT_TTL_SECONDS);
    }
    if (photo?.file_id) {
      const partId = messageId || Date.now();
      await kvPutJson(
        env,
        `tg:post_photo:${userId}:${String(partId).padStart(12, "0")}`,
        {
          file_id: photo.file_id,
          file_unique_id: photo.file_unique_id || photo.file_id,
          createdAt: Date.now(),
        },
        POST_DRAFT_TTL_SECONDS
      );
    }
    return getPostDraft(env, userId);
  }

  // Fallback для упрощённых KV без .list()
  const key = `tg:post_draft:${userId}`;
  const draft = (await kvGetJson(env, key)) || { text: "", photos: [] };
  if (cleanText) draft.text = cleanText;
  if (photo?.file_id) {
    const uid = photo.file_unique_id || photo.file_id;
    if (!draft.photos.some((p) => (p.file_unique_id || p.file_id) === uid) && draft.photos.length < 4) {
      draft.photos.push({ file_id: photo.file_id, file_unique_id: uid });
    }
  }
  await kvPutJson(env, key, draft, POST_DRAFT_TTL_SECONDS);
  return draft;
}

export async function getPostDraft(env, userId) {
  if (canUseKvList(env)) {
    const textObj = await kvGetJson(env, `tg:post_text:${userId}`);
    const photoKeys = (await kvListKeys(env, `tg:post_photo:${userId}:`)).sort();
    const photos = [];
    const seen = new Set();
    for (const k of photoKeys) {
      const p = await kvGetJson(env, k);
      if (!p?.file_id) continue;
      const uid = p.file_unique_id || p.file_id;
      if (seen.has(uid)) continue;
      seen.add(uid);
      photos.push({ file_id: p.file_id, file_unique_id: uid });
      if (photos.length >= 4) break;
    }
    return {
      text: String(textObj?.text || ""),
      photos,
    };
  }
  const draft = await kvGetJson(env, `tg:post_draft:${userId}`);
  return {
    text: String(draft?.text || ""),
    photos: Array.isArray(draft?.photos) ? draft.photos.slice(0, 4) : [],
  };
}

export async function clearPostDraftPhotos(env, userId) {
  if (canUseKvList(env)) {
    const photoKeys = await kvListKeys(env, `tg:post_photo:${userId}:`);
    for (const k of photoKeys) {
      await kvDelete(env, k);
    }
    return;
  }
  const draft = await getPostDraft(env, userId);
  await kvPutJson(env, `tg:post_draft:${userId}`, { text: draft.text, photos: [] }, POST_DRAFT_TTL_SECONDS);
}

export async function clearPostDraft(env, userId) {
  await kvDelete(env, `tg:post_text:${userId}`);
  await kvDelete(env, `tg:post_draft:${userId}`);
  if (canUseKvList(env)) {
    const photoKeys = await kvListKeys(env, `tg:post_photo:${userId}:`);
    for (const k of photoKeys) {
      await kvDelete(env, k);
    }
  }
}

export async function claimMediaGroupAck(env, userId, mediaGroupId) {
  if (!mediaGroupId) return true;
  const key = `tg:post_mg_ack:${userId}:${mediaGroupId}`;
  const existing = await kvGetJson(env, key);
  if (existing) return false;
  await kvPutJson(env, key, { acked: true, expiresAt: Date.now() + 30000 }, 60);
  return true;
}
