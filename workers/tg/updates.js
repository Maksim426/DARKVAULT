/**
 * DARKVAULT («Подземелье Тьмы») — автопубликация обновлений:
 * 1) HTTP POST /api/publish-update (защищён WEBHOOK_SECRET)
 * 2) Команда /post в ЛС для админа (с поддержкой 1–4 скриншотов и альбомов)
 * Публикует одновременно в Telegram-канал и в тему «Обновления» супергруппы.
 */

import {
  BTN,
  isAdminUser,
  isSafePublicHttpsUrl,
  jsonResponse,
  timingSafeEqual,
} from "./config.js";
import {
  clearPostDraft,
  clearPostDraftPhotos,
  clearUserState,
  claimMediaGroupAck,
  getPostDraft,
  incrementChatStat,
  savePostDraftPart,
  setUserState,
} from "./kv.js";
import { sendPostToTarget, sendTelegramMessage } from "./telegram_api.js";
import { ensureUpdateFooterLinks, generateUpdateAnnouncement } from "./ai.js";

function extractProvidedWebhookSecret(request) {
  const xWebhook = request.headers.get("X-Webhook-Secret");
  if (xWebhook) return xWebhook.trim();
  const xTg = request.headers.get("X-Telegram-Bot-Api-Secret-Token");
  if (xTg) return xTg.trim();
  const auth = request.headers.get("Authorization") || "";
  const bearer = auth.match(/^Bearer\s+(.+)$/i);
  if (bearer) return bearer[1].trim();
  return "";
}

function arrayBufferToBase64(buf) {
  const bytes = new Uint8Array(buf);
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export async function publishUpdateReport(
  env,
  cfg,
  {
    version = "latest",
    changes = [],
    screenshots = [],
    skipAi = false,
    rawText = "",
    channelIdOverride = "",
    groupIdOverride = "",
    updatesTopicIdOverride = null,
  } = {}
) {
  const targetChannelId = channelIdOverride || cfg.channelId;
  const targetGroupId = groupIdOverride || cfg.groupId;
  const targetTopicId = updatesTopicIdOverride ?? cfg.updatesTopicId;

  let finalText;
  let usedGemini = false;

  if (skipAi && String(rawText || "").trim()) {
    finalText = ensureUpdateFooterLinks(rawText);
  } else {
    const aiResult = await generateUpdateAnnouncement(cfg, {
      version,
      changes: changes.length > 0 ? changes : rawText,
      skipAi,
    });
    finalText = aiResult.text;
    usedGemini = Boolean(aiResult.usedGemini);
  }

  const safeScreenshots = Array.isArray(screenshots) ? screenshots.slice(0, 4) : [];

  const targets = {
    channel: { configured: Boolean(targetChannelId), ok: false, skipped: !targetChannelId },
    groupTopic: {
      configured: Boolean(targetGroupId),
      topicId: targetTopicId || null,
      ok: false,
      skipped: !targetGroupId,
    },
  };

  if (targetChannelId) {
    try {
      const res = await sendPostToTarget(cfg, {
        chatId: targetChannelId,
        messageThreadId: null,
        text: finalText,
        screenshots: safeScreenshots,
        version,
      });
      targets.channel = { configured: true, chatId: targetChannelId, ...res };
    } catch (err) {
      targets.channel = {
        configured: true,
        chatId: targetChannelId,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  if (targetGroupId) {
    try {
      const res = await sendPostToTarget(cfg, {
        chatId: targetGroupId,
        messageThreadId: targetTopicId,
        text: finalText,
        screenshots: safeScreenshots,
        version,
      });
      targets.groupTopic = {
        configured: true,
        chatId: targetGroupId,
        topicId: targetTopicId || null,
        ...res,
      };
      if (res.ok) {
        await incrementChatStat(env, targetGroupId, "updatesPublished", 1);
      }
    } catch (err) {
      targets.groupTopic = {
        configured: true,
        chatId: targetGroupId,
        topicId: targetTopicId || null,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  const anySuccess = Boolean(targets.channel.ok || targets.groupTopic.ok);
  return {
    ok: anySuccess,
    usedGemini,
    text: finalText,
    screenshotsCount: safeScreenshots.length,
    targets,
  };
}

export async function handlePublishUpdateHttp(request, env, cfg) {
  if (!cfg.webhookSecret) {
    return jsonResponse({ ok: false, error: "WEBHOOK_SECRET is not configured" }, 401);
  }
  const provided = extractProvidedWebhookSecret(request);
  if (!timingSafeEqual(provided, cfg.webhookSecret)) {
    return jsonResponse({ ok: false, error: "Unauthorized" }, 401);
  }

  let version = "latest";
  let changes = [];
  let rawText = "";
  let skipAi = false;
  const screenshots = [];

  const contentType = String(request.headers.get("Content-Type") || "").toLowerCase();
  if (contentType.includes("multipart/form-data")) {
    let form;
    try {
      form = await request.formData();
    } catch (_) {
      return jsonResponse({ ok: false, error: "Invalid multipart/form-data body" }, 400);
    }
    version = String(form.get("version") || "latest").trim() || "latest";
    rawText = String(form.get("text") || form.get("changelog") || form.get("releaseNotes") || "").trim();
    const rawChanges = form.get("changes") || form.get("commits");
    if (typeof rawChanges === "string" && rawChanges.trim()) {
      try {
        const parsed = JSON.parse(rawChanges);
        changes = Array.isArray(parsed) ? parsed : [rawChanges];
      } catch (_) {
        changes = [rawChanges];
      }
    }
    skipAi = String(form.get("skipAi") || "").toLowerCase() === "true";

    for (const [, value] of form.entries()) {
      if (screenshots.length >= 4) break;
      if (value && typeof value === "object" && typeof value.arrayBuffer === "function") {
        const ab = await value.arrayBuffer();
        if (ab.byteLength > 0 && ab.byteLength <= 10 * 1024 * 1024) {
          screenshots.push({
            data: arrayBufferToBase64(ab),
            mimeType: value.type || "image/png",
            filename: value.name || `screenshot_${screenshots.length + 1}.png`,
          });
        }
      }
    }
  } else {
    let body;
    try {
      body = await request.json();
    } catch (_) {
      return jsonResponse({ ok: false, error: "Invalid JSON body" }, 400);
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return jsonResponse({ ok: false, error: "Body must be a JSON object" }, 400);
    }

    version = String(body.version || body.tag || "latest").trim() || "latest";
    skipAi = Boolean(body.skipAi || body.raw);
    rawText = String(body.text || body.releaseNotes || body.changelog || "").trim();

    if (Array.isArray(body.commits)) {
      changes = body.commits;
    } else if (Array.isArray(body.changes)) {
      changes = body.changes;
    } else if (typeof body.changes === "string" && body.changes.trim()) {
      changes = [body.changes.trim()];
    } else if (typeof body.commits === "string" && body.commits.trim()) {
      changes = [body.commits.trim()];
    }

    const rawShots = Array.isArray(body.screenshots)
      ? body.screenshots
      : Array.isArray(body.images)
        ? body.images
        : [];

    for (const item of rawShots.slice(0, 4)) {
      if (typeof item === "string") {
        const s = item.trim();
        if (/^https?:\/\//i.test(s)) {
          if (!isSafePublicHttpsUrl(s)) {
            return jsonResponse({ ok: false, error: "Invalid or unsafe screenshot URL (HTTPS public URLs only)" }, 400);
          }
        }
        screenshots.push(s);
      } else if (item && typeof item === "object") {
        if (typeof item.url === "string" && !isSafePublicHttpsUrl(item.url)) {
          return jsonResponse({ ok: false, error: "Invalid or unsafe screenshot URL (HTTPS public URLs only)" }, 400);
        }
        screenshots.push(item);
      }
    }
  }

  if (changes.length === 0 && !rawText && screenshots.length === 0 && version === "latest") {
    return jsonResponse({ ok: false, error: "Provide version, changes/commits, text, or screenshots" }, 400);
  }

  if (!cfg.channelId && !cfg.groupId) {
    return jsonResponse(
      { ok: false, error: "Neither TELEGRAM_CHANNEL_ID nor TELEGRAM_GROUP_ID is configured" },
      400
    );
  }

  const result = await publishUpdateReport(env, cfg, {
    version,
    changes,
    screenshots,
    skipAi,
    rawText,
  });

  return jsonResponse(result, result.ok ? 200 : 502);
}

// --- Команда /post в ЛС админа ---

function postDraftInlineKeyboard(draft) {
  const hasContent = Boolean(draft.text || (draft.photos && draft.photos.length > 0));
  const rows = [];
  if (hasContent) {
    rows.push([
      { text: "🚀 Опубликовать (через ИИ)", callback_data: "post:publish_ai" },
      { text: "📝 Как есть", callback_data: "post:publish_raw" },
    ]);
  }
  if (draft.photos && draft.photos.length > 0) {
    rows.push([{ text: "🗑 Сбросить скриншоты", callback_data: "post:clear_photos" }]);
  }
  rows.push([{ text: "❌ Отменить /post", callback_data: "post:cancel" }]);
  return { inline_keyboard: rows };
}

function formatDraftStatusMessage(draft) {
  const photoCount = draft.photos?.length || 0;
  const textPreview = draft.text
    ? `${draft.text.slice(0, 350)}${draft.text.length > 350 ? "…" : ""}`
    : "(пока не добавлен)";

  return (
    `🕯 ЧЕРНОВИК ПОСТА ОБНОВЛЕНИЯ\n\n` +
    `• Скриншоты: ${photoCount}/4\n` +
    `• Текст изменений:\n${textPreview}\n\n` +
    `Отправьте ещё текст или скриншоты (до 4 шт.) либо нажмите кнопку публикации ниже.`
  );
}

export async function startAdminPostCommand(env, cfg, msg, userId, chatId, initialText = "") {
  if (!isAdminUser(cfg, userId, chatId)) {
    await sendTelegramMessage(cfg, chatId, "⛔ Команда /post доступна только главному администратору.");
    return;
  }

  await clearPostDraft(env, userId);
  await setUserState(env, userId, { mode: "awaiting_post", createdAt: Date.now() }, 3600);

  const photos = Array.isArray(msg.photo) && msg.photo.length > 0 ? msg.photo : null;
  const bestPhoto = photos ? photos[photos.length - 1] : null;
  const cleanInitial = String(initialText || "").trim();

  if (cleanInitial || bestPhoto) {
    const draft = await savePostDraftPart(env, userId, {
      text: cleanInitial,
      photo: bestPhoto,
      messageId: msg.message_id,
    });
    if (!msg.media_group_id || (await claimMediaGroupAck(env, userId, msg.media_group_id))) {
      await sendTelegramMessage(cfg, chatId, formatDraftStatusMessage(draft), postDraftInlineKeyboard(draft));
    }
    return;
  }

  await sendTelegramMessage(
    cfg,
    chatId,
    `🕯 РЕЖИМ ПУБЛИКАЦИИ ОБНОВЛЕНИЯ (/post)\n\n` +
      `Отправьте список изменений/коммитов (текстом) и прикрепите от 1 до 4 скриншотов (можно одним альбомом или по отдельности).\n\n` +
      `Пост уйдёт сразу в:\n` +
      `1) Канал: ${cfg.channelId || "не задан"}\n` +
      `2) Группу (тема «Обновления»): ${cfg.groupId ? `${cfg.groupId} (topic: ${cfg.updatesTopicId ?? "General"})` : "не задана"}\n\n` +
      `Для выхода нажмите «${BTN.CANCEL}» или отправьте /cancel.`,
    { inline_keyboard: [[{ text: "❌ Отменить /post", callback_data: "post:cancel" }]] }
  );
}

export async function handleAdminPostDraftInput(env, cfg, msg, userId, chatId, rawText) {
  const low = String(rawText || "").trim().toLowerCase();
  if (low === "/publish" || low === "опубликовать") {
    await executeAdminPostPublish(env, cfg, userId, chatId, { useAi: true });
    return;
  }

  const photos = Array.isArray(msg.photo) && msg.photo.length > 0 ? msg.photo : null;
  const bestPhoto = photos ? photos[photos.length - 1] : null;
  const cleanText = String(rawText || "").trim();

  if (!cleanText && !bestPhoto) {
    await sendTelegramMessage(
      cfg,
      chatId,
      "Пришлите текст изменений или скриншот (фото) для обновления, либо нажмите «Отменить /post»."
    );
    return;
  }

  const draft = await savePostDraftPart(env, userId, {
    text: cleanText,
    photo: bestPhoto,
    messageId: msg.message_id,
  });

  if (msg.media_group_id) {
    const shouldAck = await claimMediaGroupAck(env, userId, msg.media_group_id);
    if (!shouldAck) return;
  }

  await sendTelegramMessage(cfg, chatId, formatDraftStatusMessage(draft), postDraftInlineKeyboard(draft));
}

export async function executeAdminPostPublish(env, cfg, userId, chatId, { useAi = true } = {}) {
  const draft = await getPostDraft(env, userId);
  if (!draft.text && (!draft.photos || draft.photos.length === 0)) {
    await sendTelegramMessage(cfg, chatId, "Черновик пуст. Сначала отправьте текст изменений или 1–4 скриншота.");
    return;
  }

  if (!cfg.channelId && !cfg.groupId) {
    await sendTelegramMessage(
      cfg,
      chatId,
      "⚠️ Не заданы TELEGRAM_CHANNEL_ID и TELEGRAM_GROUP_ID — некуда публиковать обновление."
    );
    return;
  }

  const result = await publishUpdateReport(env, cfg, {
    version: "latest",
    changes: draft.text ? [draft.text] : [],
    rawText: draft.text,
    screenshots: draft.photos.map((p) => p.file_id),
    skipAi: !useAi,
  });

  await clearPostDraft(env, userId);
  await clearUserState(env, userId);

  const chStatus = result.targets.channel.skipped
    ? "пропущен (не задан TELEGRAM_CHANNEL_ID)"
    : result.targets.channel.ok
      ? `✅ отправлено (${result.targets.channel.mode}, фото: ${result.targets.channel.photosSent || 0})`
      : `❌ ошибка: ${result.targets.channel.error || "неизвестно"}`;

  const grStatus = result.targets.groupTopic.skipped
    ? "пропущена (не задан TELEGRAM_GROUP_ID)"
    : result.targets.groupTopic.ok
      ? `✅ отправлено в тему ${result.targets.groupTopic.topicId ?? "General"} (${result.targets.groupTopic.mode}, фото: ${result.targets.groupTopic.photosSent || 0})`
      : `❌ ошибка: ${result.targets.groupTopic.error || "неизвестно"}`;

  await sendTelegramMessage(
    cfg,
    chatId,
    `📣 ОТЧЁТ О ПУБЛИКАЦИИ ОБНОВЛЕНИЯ\n\n` +
      `• Обработка Gemini: ${result.usedGemini ? "да" : "нет (шаблон/как есть)"}\n` +
      `• Канал: ${chStatus}\n` +
      `• Группа: ${grStatus}\n\n` +
      `Итоговый текст:\n${result.text.slice(0, 1200)}`
  );
}

export async function handlePostCallback(env, cfg, userId, chatId, data) {
  if (!isAdminUser(cfg, userId, chatId)) {
    await sendTelegramMessage(cfg, chatId, "⛔ Действие доступно только администратору.");
    return true;
  }
  if (data === "post:publish_ai") {
    await executeAdminPostPublish(env, cfg, userId, chatId, { useAi: true });
    return true;
  }
  if (data === "post:publish_raw") {
    await executeAdminPostPublish(env, cfg, userId, chatId, { useAi: false });
    return true;
  }
  if (data === "post:clear_photos") {
    await clearPostDraftPhotos(env, userId);
    const draft = await getPostDraft(env, userId);
    await sendTelegramMessage(cfg, chatId, formatDraftStatusMessage(draft), postDraftInlineKeyboard(draft));
    return true;
  }
  if (data === "post:cancel") {
    await clearPostDraft(env, userId);
    await clearUserState(env, userId);
    await sendTelegramMessage(cfg, chatId, "Публикация отменена, черновик очищен.");
    return true;
  }
  return false;
}
