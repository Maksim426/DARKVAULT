/**
 * DARKVAULT («Подземелье Тьмы») — чат-менеджер в стиле Iris для супергруппы с темами (Topics / Forum).
 * Все ответы, модерация и реакции сохраняют message_thread_id.
 */

import {
  AUTO_MUTE_SECONDS,
  LINKS,
  WARN_LIMIT,
  formatUserDisplayName,
  isAdminUser,
} from "./config.js";
import {
  createEmptyMemberProfile,
  getMemberProfile,
  incrementChatStat,
  isRepOnCooldown,
  resolveUserByUsername,
  saveMemberProfile,
  setRepCooldown,
  touchMemberActivity,
} from "./kv.js";
import {
  callTelegramApi,
  getChatMemberStatus,
  sendTelegramMessage,
} from "./telegram_api.js";
import { askGeminiAssistant } from "./ai.js";

const FULL_UNMUTE_PERMISSIONS = Object.freeze({
  can_send_messages: true,
  can_send_audios: true,
  can_send_documents: true,
  can_send_photos: true,
  can_send_videos: true,
  can_send_video_notes: true,
  can_send_voice_notes: true,
  can_send_polls: true,
  can_send_other_messages: true,
  can_add_web_page_previews: true,
});

const FULL_MUTE_PERMISSIONS = Object.freeze({
  can_send_messages: false,
  can_send_audios: false,
  can_send_documents: false,
  can_send_photos: false,
  can_send_videos: false,
  can_send_video_notes: false,
  can_send_voice_notes: false,
  can_send_polls: false,
  can_send_other_messages: false,
  can_add_web_page_previews: false,
});

/**
 * В супергруппах с темами Telegram часто подставляет reply_to_message,
 * указывающее на корневое сообщение создания темы (forum_topic_created).
 * Эта функция отфильтровывает системный корень темы и возвращает только явный ответ на сообщение.
 */
export function getExplicitReplyMessage(msg) {
  const reply = msg?.reply_to_message;
  if (!reply || typeof reply !== "object") return null;
  if (
    reply.forum_topic_created ||
    reply.forum_topic_edited ||
    reply.forum_topic_closed ||
    reply.forum_topic_reopened ||
    reply.general_forum_topic_hidden ||
    reply.general_forum_topic_unhidden
  ) {
    return null;
  }
  if (
    msg.is_topic_message &&
    msg.message_thread_id &&
    Number(reply.message_id) === Number(msg.message_thread_id)
  ) {
    return null;
  }
  return reply;
}

export function getThreadIdForMsg(msg) {
  if (!msg?.chat || msg.chat.type === "private") return null;
  const tid = Number(msg.message_thread_id);
  return Number.isInteger(tid) && tid > 0 ? tid : null;
}

export function parseDurationToken(token) {
  const raw = String(token || "").trim().toLowerCase();
  const match = raw.match(/^(\d{1,5})\s*(с|сек|s|sec|м|мин|m|min|ч|час|часа|часов|h|hr|д|дн|дня|дней|d|day|н|нед|w)$/i);
  if (!match) return null;
  const amount = Number(match[1]);
  const unit = match[2].toLowerCase();
  if (!Number.isFinite(amount) || amount <= 0) return null;

  let mult = 60;
  if (/^(с|сек|s|sec)$/.test(unit)) mult = 1;
  else if (/^(м|мин|m|min)$/.test(unit)) mult = 60;
  else if (/^(ч|час|часа|часов|h|hr)$/.test(unit)) mult = 3600;
  else if (/^(д|дн|дня|дней|d|day)$/.test(unit)) mult = 86400;
  else if (/^(н|нед|w)$/.test(unit)) mult = 604800;

  const rawSec = amount * mult;
  // Telegram restrictChatMember считает <30с и >366д бессрочным — ограничиваем безопасно
  const clamped = Math.max(30, Math.min(365 * 86400, rawSec));
  return { seconds: clamped, label: formatDurationRu(clamped) };
}

export function formatDurationRu(seconds) {
  const s = Math.max(1, Math.round(seconds));
  if (s % 604800 === 0) return `${s / 604800} нед.`;
  if (s % 86400 === 0) return `${s / 86400} д.`;
  if (s % 3600 === 0) return `${s / 3600} ч.`;
  if (s % 60 === 0) return `${s / 60} мин.`;
  return `${s} сек.`;
}

function stripBotMentionFromCommand(rawCommand, botUsername) {
  const match = String(rawCommand || "").match(/^(\/[a-zA-Z0-9_]+)(?:@([a-zA-Z0-9_]+))?/);
  if (!match) return rawCommand;
  if (match[2] && botUsername && match[2].toLowerCase() !== botUsername.toLowerCase()) {
    return null; // команда адресована другому боту
  }
  return match[1].toLowerCase();
}

async function resolveTargetUser(env, msg, restText, chatId) {
  const explicitReply = getExplicitReplyMessage(msg);
  if (explicitReply?.from?.id) {
    return {
      user: explicitReply.from,
      replyMsg: explicitReply,
      restText: String(restText || "").trim(),
    };
  }

  // Проверяем text_mention
  const entities = Array.isArray(msg.entities) ? msg.entities : [];
  for (const ent of entities) {
    if (ent.type === "text_mention" && ent.user?.id) {
      const mentionText = String(msg.text || "").slice(ent.offset, ent.offset + ent.length);
      const cleanedRest = String(restText || "").replace(mentionText, "").trim();
      return { user: ent.user, replyMsg: null, restText: cleanedRest };
    }
  }

  const trimmed = String(restText || "").trim();
  if (!trimmed) return { user: null, replyMsg: null, restText: "" };

  const tokens = trimmed.split(/\s+/);
  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i];
    if (tok.startsWith("@") && tok.length >= 4) {
      const found = await resolveUserByUsername(env, chatId, tok.slice(1));
      const newTokens = [...tokens.slice(0, i), ...tokens.slice(i + 1)];
      if (found?.userId) {
        return {
          user: {
            id: Number(found.userId) || found.userId,
            username: found.username || tok.slice(1),
            first_name: found.firstName || "",
            last_name: found.lastName || "",
          },
          replyMsg: null,
          restText: newTokens.join(" ").trim(),
        };
      }
      return { user: null, unresolvedToken: tok, replyMsg: null, restText: newTokens.join(" ").trim() };
    }
    if (/^\d{5,20}$/.test(tok)) {
      const newTokens = [...tokens.slice(0, i), ...tokens.slice(i + 1)];
      return {
        user: { id: Number(tok) },
        replyMsg: null,
        restText: newTokens.join(" ").trim(),
      };
    }
  }

  return { user: null, replyMsg: null, restText: trimmed };
}

async function verifyGroupAdminAccess(cfg, msg, chatId, userId) {
  if (isAdminUser(cfg, userId)) {
    return { allowed: true, role: "global_admin" };
  }
  if (msg.sender_chat && String(msg.sender_chat.id) === String(chatId)) {
    return { allowed: true, role: "anonymous_admin" };
  }
  const member = await getChatMemberStatus(cfg, chatId, userId);
  if (member && (member.status === "creator" || member.status === "administrator")) {
    return { allowed: true, role: member.status };
  }
  return { allowed: false, role: member?.status || "member" };
}

async function checkProtectedTarget(cfg, chatId, targetUserId, actorRole) {
  const tId = String(targetUserId || "");
  if (!tId) return "Не указан пользователь.";
  if (cfg.botId && tId === String(cfg.botId)) {
    return "Я не могу применить это действие к самому себе.";
  }
  if (isAdminUser(cfg, tId)) {
    return "Нельзя применить модерацию к главному администратору бота.";
  }
  const member = await getChatMemberStatus(cfg, chatId, tId);
  if (member?.status === "creator") {
    return "Нельзя применить модерацию к владельцу группы.";
  }
  if (member?.status === "administrator" && actorRole !== "global_admin" && actorRole !== "creator") {
    return "Обычный администратор не может наказывать другого администратора.";
  }
  return null;
}

function getRulesText(cfg) {
  return (
    `📜 ПРАВИЛА КОМЬЮНИТИ DARKVAULT («Подземелье Тьмы»)\n\n` +
    `1. Уважайте участников и команду: без оскорблений, травли, токсичности и провокаций.\n` +
    `2. Соблюдайте тематику веток (Topics) — обновления, вопросы по игре, моды, баги и общение идут в свои темы.\n` +
    `3. Запрещён спам, флуд, скам-ссылки, реклама и сторонний пиар без согласования с админами.\n` +
    `4. В модах и скриптах (.py) запрещён вредоносный код.\n` +
    `5. 3 предупреждения (варна) приводят к автоматическому муту на 24 часа.\n\n` +
    `💡 Полезные команды: «профиль», «кто я», «варны», «+» / «спасибо» в ответ на полезное сообщение.\n` +
    `🌐 Сайт и моды: ${LINKS.site} · Канал: ${cfg.channelUrl}`
  );
}

function getWelcomeText(newMembers, cfg) {
  const names = newMembers
    .map((u) => (u.username ? `@${u.username}` : formatUserDisplayName(u)))
    .join(", ");

  return (
    `🕯 Добро пожаловать во тьму DARKVAULT, ${names}!\n\n` +
    `Чтобы не заблудиться в лабиринте тем нашей группы:\n` +
    `• 📣 Обновления — свежие релизы, патчи и скриншоты.\n` +
    `• ❓ Помощь и вопросы — запуск на Android / Windows / Linux, механики, боссы.\n` +
    `• 🧩 Моды (.py) — обсуждение и идеи для редактора модов.\n` +
    `• 🐞 Баги и предложения — репорты разработчику.\n\n` +
    `Напишите «правила» или «профиль», а если нужна помощь — позовите бота словом «бот» или через @${cfg.botUsername}.`
  );
}

function formatProfileCard(profile, targetUser, isAdminFlag) {
  const displayName =
    [profile.firstName || targetUser?.first_name, profile.lastName || targetUser?.last_name]
      .filter(Boolean)
      .join(" ")
      .trim() ||
    (profile.username || targetUser?.username ? `@${profile.username || targetUser?.username}` : `ID ${profile.userId}`);
  const uname = profile.username || targetUser?.username ? `@${profile.username || targetUser?.username}` : "нет";
  const activeWarns = Array.isArray(profile.warns) ? profile.warns.length : 0;

  return (
    `🪪 ПРОФИЛЬ ПУТНИКА DARKVAULT\n\n` +
    `• Имя: ${displayName} (${uname})\n` +
    `• ID: ${profile.userId}\n` +
    `• Статус: ${isAdminFlag ? "Хранитель (Админ)" : "Искатель (Участник)"}\n` +
    `• Репутация: ${Number(profile.reputation || 0)} 🕯\n` +
    `• Варны: ${activeWarns}/${WARN_LIMIT} (всего за историю: ${Number(profile.totalWarns || 0)})\n` +
    `• Сообщений в чате: ${Number(profile.messagesCount || 0)}`
  );
}

function parseMuteArgs(restText) {
  const tokens = String(restText || "").trim().split(/\s+/).filter(Boolean);
  let duration = null;
  const reasonParts = [];
  for (let i = 0; i < tokens.length; i += 1) {
    if (!duration) {
      const parsed = parseDurationToken(tokens[i]);
      if (parsed) {
        duration = parsed;
        continue;
      }
    }
    reasonParts.push(tokens[i]);
  }
  if (!duration) {
    duration = { seconds: 3600, label: "1 ч." };
  }
  return {
    seconds: duration.seconds,
    durationLabel: duration.label,
    reason: reasonParts.join(" ").trim() || "не указана",
  };
}

function detectAiGroupTrigger(cfg, msg, rawText) {
  const text = String(rawText || "").trim();
  if (!text) return { triggered: false, query: "" };

  const botUsername = cfg.botUsername.toLowerCase();
  const mentionRegex = new RegExp(`@${botUsername}(?=$|[\\s,!?.:;])`, "i");

  if (mentionRegex.test(text)) {
    return {
      triggered: true,
      query: text.replace(new RegExp(`@${botUsername}`, "ig"), "").trim() || "Привет! Расскажи о DARKVAULT.",
    };
  }

  const reply = getExplicitReplyMessage(msg);
  if (reply?.from?.is_bot) {
    const replyBotId = String(reply.from.id || "");
    const replyBotUsername = String(reply.from.username || "").toLowerCase();
    if (
      (cfg.botId && replyBotId === String(cfg.botId)) ||
      (replyBotUsername && replyBotUsername === botUsername) ||
      (!cfg.botId && !replyBotUsername)
    ) {
      return {
        triggered: true,
        query: text,
        replyContext: String(reply.text || reply.caption || "").trim(),
      };
    }
  }

  // Обращение к боту по слову «бот» / «темный бот» / «darkvault бот» (границы для кириллицы!)
  const botWordRegex = /(?:^|[\s,!?.:;«»"'(])(?:т[её]мный\s+бот|бот)(?:$|[\s,!?.:;»"')])/i;
  if (botWordRegex.test(text)) {
    const cleaned = text
      .replace(/^(?:эй[,!\s]+)?(?:т[её]мный\s+бот|бот)[\s,!:.-]*/i, "")
      .trim();
    return {
      triggered: true,
      query: cleaned || text,
    };
  }

  return { triggered: false, query: "" };
}

function buildLocalPlatformHelpFallback(query) {
  const low = String(query || "").toLowerCase();
  if (/(android|apk|андроид|телефон)/i.test(low)) {
    return (
      `📱 Установка DARKVAULT на Android:\n` +
      `1. Скачайте DarkVault.apk: https://github.com/Maksim426/DARKVAULT-GAME/releases/latest/download/DarkVault.apk\n` +
      `2. Откройте файл в загрузках телефона.\n` +
      `3. Если система попросит разрешение, включите «Разрешить установку из неизвестных источников» для браузера или проводника.\n` +
      `4. Нажмите «Установить» и запустите игру — распаковка и ПК не нужны.`
    );
  }
  if (/(windows|exe|виндовс|винда|smartscreen)/i.test(low)) {
    return (
      `🖥 Запуск DARKVAULT на Windows:\n` +
      `1. Скачайте DarkVault.exe: https://github.com/Maksim426/DARKVAULT-GAME/releases/latest/download/DarkVault.exe\n` +
      `2. Запустите файл двойным кликом (установка не требуется).\n` +
      `3. Если появится окно SmartScreen — нажмите «Подробнее» → «Выполнить в любом случае».`
    );
  }
  if (/(linux|appimage|\.deb|tar\.gz|линукс|ubuntu)/i.test(low)) {
    return (
      `🐧 Запуск DARKVAULT на Linux:\n` +
      `• AppImage: chmod +x DarkVault-x86_64.AppImage && ./DarkVault-x86_64.AppImage\n` +
      `• Ubuntu/Debian (.deb): sudo apt install ./DarkVault.deb\n` +
      `• Архив (.tar.gz): tar -xzf DarkVault-Linux.tar.gz && chmod +x ./DarkVault && ./DarkVault`
    );
  }
  return (
    `🕯 Я на связи! Могу подсказать, как скачать и установить DARKVAULT на Android, Windows или Linux, рассказать про героев, артефакты и моды (.py).\n` +
    `• Сайт и моды: ${LINKS.site}\n` +
    `• Релизы: ${LINKS.releases}`
  );
}

export async function handleGroupOrTopicMessage(env, cfg, msg) {
  const chatId = String(msg.chat.id);
  const threadOpts = { messageThreadId: getThreadIdForMsg(msg) };
  const from = msg.from || {};
  const userId = from.id ? String(from.id) : "";

  // 1. Приветствие новых участников
  if (Array.isArray(msg.new_chat_members) && msg.new_chat_members.length > 0) {
    const humans = msg.new_chat_members.filter((m) => !m.is_bot);
    for (const member of humans) {
      await touchMemberActivity(env, chatId, member, { incrementMessage: false });
    }
    if (humans.length > 0) {
      await sendTelegramMessage(cfg, chatId, getWelcomeText(humans, cfg), threadOpts);
    }
    return true;
  }

  // Фиксируем активность отправителя в KV (если не бот)
  if (userId && !from.is_bot) {
    await touchMemberActivity(env, chatId, from, { incrementMessage: true });
  }

  const rawText = String(msg.text || msg.caption || "").trim();
  if (!rawText) return true;

  // Разбираем первую команду / слово
  const firstLine = rawText.split(/\r?\n/)[0].trim();
  const spaceIdx = firstLine.search(/\s/);
  const headToken = spaceIdx === -1 ? firstLine : firstLine.slice(0, spaceIdx);
  const afterHead = spaceIdx === -1 ? rawText.slice(headToken.length).trim() : rawText.slice(spaceIdx).trim();

  let slashCmd = null;
  if (headToken.startsWith("/")) {
    slashCmd = stripBotMentionFromCommand(headToken, cfg.botUsername);
    if (slashCmd === null) return true; // команда чужого бота
  }

  const lowFull = rawText.toLowerCase();
  const actorName = formatUserDisplayName(from);

  // 2. /topic_id — показывает chat_id и message_thread_id (для админов)
  if (slashCmd === "/topic_id" || lowFull === "topic_id" || lowFull === "!topic_id") {
    const access = await verifyGroupAdminAccess(cfg, msg, chatId, userId);
    if (!access.allowed) {
      await sendTelegramMessage(cfg, chatId, "⛔ Команда /topic_id доступна только администраторам.", threadOpts);
      return true;
    }
    const tid = threadOpts.messageThreadId;
    const topicName = msg.reply_to_message?.forum_topic_created?.name;
    const text =
      `🧭 ДАННЫЕ ТЕМЫ И ГРУППЫ\n\n` +
      `• chat_id (TELEGRAM_GROUP_ID): ${chatId}\n` +
      `• message_thread_id (TELEGRAM_UPDATES_TOPIC_ID): ${tid ?? "не задан (General / обычный чат)"}\n` +
      (topicName ? `• Название темы: ${topicName}\n` : "") +
      `\nДля привязки темы «Обновления»:\n` +
      `TELEGRAM_GROUP_ID = "${chatId}"\n` +
      (tid ? `TELEGRAM_UPDATES_TOPIC_ID = "${tid}"` : `# Перейдите в нужную тему (не General) и вызовите /topic_id там.`);
    await sendTelegramMessage(cfg, chatId, text, threadOpts);
    return true;
  }

  // 3. Правила
  if (slashCmd === "/rules" || /^(?:!)?правила$/i.test(lowFull)) {
    await sendTelegramMessage(cfg, chatId, getRulesText(cfg), threadOpts);
    return true;
  }

  // 4. Профиль / кто я
  if (
    slashCmd === "/profile" ||
    slashCmd === "/me" ||
    /^(?:!)?(?:профиль|кто\s+я|мой\s+профиль|стата)(?:\s|$)/i.test(lowFull)
  ) {
    const rest = slashCmd ? afterHead : rawText.replace(/^(?:!)?(?:профиль|кто\s+я|мой\s+профиль|стата)\s*/i, "");
    const resolved = await resolveTargetUser(env, msg, rest, chatId);
    const targetUser = resolved.user || from;
    const targetId = String(targetUser.id || userId);
    let profile = await getMemberProfile(env, chatId, targetId);
    if (!profile) {
      profile = createEmptyMemberProfile(targetId, targetUser);
    }
    const targetAdmin = await verifyGroupAdminAccess(cfg, { chat: msg.chat }, chatId, targetId);
    await sendTelegramMessage(cfg, chatId, formatProfileCard(profile, targetUser, targetAdmin.allowed), threadOpts);
    return true;
  }

  // 5. Репутация: ответ "+" или "спасибо"
  const explicitReply = getExplicitReplyMessage(msg);
  if (
    explicitReply?.from?.id &&
    /^(?:\+|(?:\+1)|(?:\+\+)|(?:спасибо(?:[!.,\s].*)?)|(?:спс(?:[!.,\s].*)?)|(?:благодарю(?:[!.,\s].*)?))$/i.test(rawText)
  ) {
    const targetUser = explicitReply.from;
    const targetId = String(targetUser.id);
    if (targetId === userId) {
      await sendTelegramMessage(cfg, chatId, "🕯 Самому себе репутацию начислить нельзя.", threadOpts);
      return true;
    }
    if (targetUser.is_bot) {
      await sendTelegramMessage(cfg, chatId, "🕯 Рад помочь в лабиринтах DARKVAULT!", threadOpts);
      return true;
    }
    const onCooldown = await isRepOnCooldown(env, chatId, userId, targetId);
    if (onCooldown) {
      await sendTelegramMessage(
        cfg,
        chatId,
        "⏳ Вы недавно уже благодарили этого участника. Повторить можно через 5 минут.",
        threadOpts
      );
      return true;
    }
    const targetProfile =
      (await getMemberProfile(env, chatId, targetId)) || createEmptyMemberProfile(targetId, targetUser);
    targetProfile.reputation = Number(targetProfile.reputation || 0) + 1;
    if (targetUser.username) targetProfile.username = targetUser.username;
    if (targetUser.first_name) targetProfile.firstName = targetUser.first_name;
    await saveMemberProfile(env, chatId, targetProfile);
    await setRepCooldown(env, chatId, userId, targetId);

    const targetName = formatUserDisplayName(targetUser);
    await sendTelegramMessage(
      cfg,
      chatId,
      `🕯 ${actorName} повысил(а) репутацию ${targetName} (+1, всего: ${targetProfile.reputation}).`,
      threadOpts
    );
    return true;
  }

  // 6. Базовые RP-реакции: обнять, пожать руку, дать пять
  const rpMatch = rawText.match(/^(?:!)?(обнять|обнимаю|пожать\s+руку|жму\s+руку|дать\s+пять|дай\s+пять)(?:\s+(.+))?$/i);
  if (rpMatch) {
    const actionVerb = rpMatch[1].toLowerCase();
    const resolved = await resolveTargetUser(env, msg, rpMatch[2] || "", chatId);
    if (!resolved.user?.id) {
      await sendTelegramMessage(
        cfg,
        chatId,
        "Ответьте этой RP-командой на сообщение участника или укажите @username.",
        threadOpts
      );
      return true;
    }
    const targetName = formatUserDisplayName(resolved.user);
    let line;
    if (actionVerb.startsWith("обн")) {
      line = `🫂 ${actorName} крепко обнял(а) ${targetName} посреди холодных стен подземелья.`;
    } else if (actionVerb.includes("рук")) {
      line = `🤝 ${actorName} уважительно пожал(а) руку ${targetName}.`;
    } else {
      line = `🖐 ${actorName} дал(а) пять ${targetName}!`;
    }
    await sendTelegramMessage(cfg, chatId, line, threadOpts);
    return true;
  }

  // 7. Команды модерации (Iris-стиль + слэш-команды)
  const modMatch = !slashCmd
    ? rawText.match(
        /^(?:!)?(мут|замутить|размут|снять\s+мут|бан|забанить|разбан|разбанить|кик|выгнать|варн|пред|снять\s+варн|снять\s+предупреждение|-варн|варны|преды|удалить|удали)(?:\s+([\s\S]+))?$/i
      )
    : null;

  let modAction = null;
  let modRest = "";

  if (slashCmd) {
    const map = {
      "/mute": "mute",
      "/unmute": "unmute",
      "/ban": "ban",
      "/unban": "unban",
      "/kick": "kick",
      "/warn": "warn",
      "/unwarn": "unwarn",
      "/warns": "warns",
      "/del": "delete",
      "/delete": "delete",
    };
    if (map[slashCmd]) {
      modAction = map[slashCmd];
      modRest = afterHead;
    }
  } else if (modMatch) {
    const word = modMatch[1].toLowerCase().replace(/\s+/g, " ");
    modRest = (modMatch[2] || "").trim();
    if (word === "мут" || word === "замутить") modAction = "mute";
    else if (word === "размут" || word === "снять мут") modAction = "unmute";
    else if (word === "бан" || word === "забанить") modAction = "ban";
    else if (word === "разбан" || word === "разбанить") modAction = "unban";
    else if (word === "кик" || word === "выгнать") modAction = "kick";
    else if (word === "варн" || word === "пред") modAction = "warn";
    else if (word === "снять варн" || word === "снять предупреждение" || word === "-варн") modAction = "unwarn";
    else if (word === "варны" || word === "преды") modAction = "warns";
    else if (word === "удалить" || word === "удали") modAction = "delete";
  }

  if (modAction) {
    // "варны" без аргументов можно посмотреть и обычному участнику (свои)
    if (modAction === "warns") {
      const resolved = await resolveTargetUser(env, msg, modRest, chatId);
      const isCheckingOther = Boolean(resolved.user?.id && String(resolved.user.id) !== userId);
      if (isCheckingOther) {
        const access = await verifyGroupAdminAccess(cfg, msg, chatId, userId);
        if (!access.allowed) {
          await sendTelegramMessage(cfg, chatId, "⛔ Просмотр чужих предупреждений доступен только администраторам.", threadOpts);
          return true;
        }
      }
      const target = resolved.user || from;
      const targetId = String(target.id);
      const profile = (await getMemberProfile(env, chatId, targetId)) || createEmptyMemberProfile(targetId, target);
      const targetName = formatUserDisplayName(target);
      if (profile.warns.length === 0) {
        await sendTelegramMessage(cfg, chatId, `✅ У ${targetName} нет активных предупреждений (0/${WARN_LIMIT}).`, threadOpts);
      } else {
        const listText = profile.warns
          .map((w, idx) => `${idx + 1}. ${w.reason || "без причины"}`)
          .join("\n");
        await sendTelegramMessage(
          cfg,
          chatId,
          `⚠️ Предупреждения ${targetName} (${profile.warns.length}/${WARN_LIMIT}):\n${listText}`,
          threadOpts
        );
      }
      return true;
    }

    // Все остальные модерационные команды — строго для админов
    const access = await verifyGroupAdminAccess(cfg, msg, chatId, userId);
    if (!access.allowed) {
      await sendTelegramMessage(cfg, chatId, "⛔ Эта команда модерации доступна только администраторам.", threadOpts);
      return true;
    }

    if (modAction === "delete") {
      if (!explicitReply?.message_id) {
        await sendTelegramMessage(cfg, chatId, "Ответьте командой «удалить» на сообщение, которое нужно удалить.", threadOpts);
        return true;
      }
      const delRes = await callTelegramApi(cfg, "deleteMessage", {
        chat_id: chatId,
        message_id: explicitReply.message_id,
      });
      if (!delRes.ok) {
        await sendTelegramMessage(cfg, chatId, "⚠️ Не удалось удалить сообщение (проверьте права бота на удаление).", threadOpts);
        return true;
      }
      if (msg.message_id) {
        await callTelegramApi(cfg, "deleteMessage", {
          chat_id: chatId,
          message_id: msg.message_id,
        }).catch(() => {});
      }
      return true;
    }

    const resolved = await resolveTargetUser(env, msg, modRest, chatId);
    if (!resolved.user?.id) {
      const hint = resolved.unresolvedToken
        ? `Пользователь ${resolved.unresolvedToken} ещё не встречался в базе чата. Ответьте командой на его сообщение или укажите числовой ID.`
        : "Укажите участника: ответьте на его сообщение или напишите @username / ID.";
      await sendTelegramMessage(cfg, chatId, hint, threadOpts);
      return true;
    }

    const target = resolved.user;
    const targetId = String(target.id);
    const targetName = formatUserDisplayName(target);
    const blockReason = await checkProtectedTarget(cfg, chatId, targetId, access.role);
    if (blockReason) {
      await sendTelegramMessage(cfg, chatId, `⛔ ${blockReason}`, threadOpts);
      return true;
    }

    if (modAction === "mute") {
      const { seconds, durationLabel, reason } = parseMuteArgs(resolved.restText);
      const untilDate = Math.floor(Date.now() / 1000) + seconds;
      const res = await callTelegramApi(cfg, "restrictChatMember", {
        chat_id: chatId,
        user_id: Number(targetId) || targetId,
        permissions: FULL_MUTE_PERMISSIONS,
        until_date: untilDate,
      });
      if (!res.ok) {
        await sendTelegramMessage(cfg, chatId, "⚠️ Не удалось выдать мут (проверьте права администратора у бота).", threadOpts);
        return true;
      }
      const profile = (await getMemberProfile(env, chatId, targetId)) || createEmptyMemberProfile(targetId, target);
      profile.mutesCount = Number(profile.mutesCount || 0) + 1;
      await saveMemberProfile(env, chatId, profile);
      await incrementChatStat(env, chatId, "mutes", 1);

      await sendTelegramMessage(
        cfg,
        chatId,
        `🔇 ${targetName} получил(а) мут на ${durationLabel}.\nПричина: ${reason}`,
        threadOpts
      );
      return true;
    }

    if (modAction === "unmute") {
      const res = await callTelegramApi(cfg, "restrictChatMember", {
        chat_id: chatId,
        user_id: Number(targetId) || targetId,
        permissions: FULL_UNMUTE_PERMISSIONS,
      });
      if (!res.ok) {
        await sendTelegramMessage(cfg, chatId, "⚠️ Не удалось снять мут (проверьте права администратора у бота).", threadOpts);
        return true;
      }
      await sendTelegramMessage(cfg, chatId, `🔊 С участника ${targetName} снят мут.`, threadOpts);
      return true;
    }

    if (modAction === "ban") {
      const reason = resolved.restText || "не указана";
      const res = await callTelegramApi(cfg, "banChatMember", {
        chat_id: chatId,
        user_id: Number(targetId) || targetId,
      });
      if (!res.ok) {
        await sendTelegramMessage(cfg, chatId, "⚠️ Не удалось забанить участника (проверьте права администратора у бота).", threadOpts);
        return true;
      }
      const profile = (await getMemberProfile(env, chatId, targetId)) || createEmptyMemberProfile(targetId, target);
      profile.bansCount = Number(profile.bansCount || 0) + 1;
      await saveMemberProfile(env, chatId, profile);
      await incrementChatStat(env, chatId, "bans", 1);

      await sendTelegramMessage(cfg, chatId, `🔨 ${targetName} заблокирован(а) в группе.\nПричина: ${reason}`, threadOpts);
      return true;
    }

    if (modAction === "unban") {
      const res = await callTelegramApi(cfg, "unbanChatMember", {
        chat_id: chatId,
        user_id: Number(targetId) || targetId,
        only_if_banned: true,
      });
      if (!res.ok) {
        await sendTelegramMessage(cfg, chatId, "⚠️ Не удалось разбанить участника.", threadOpts);
        return true;
      }
      await sendTelegramMessage(cfg, chatId, `🔓 ${targetName} разблокирован(а) и может вернуться в группу.`, threadOpts);
      return true;
    }

    if (modAction === "kick") {
      const reason = resolved.restText || "не указана";
      const banRes = await callTelegramApi(cfg, "banChatMember", {
        chat_id: chatId,
        user_id: Number(targetId) || targetId,
      });
      if (!banRes.ok) {
        await sendTelegramMessage(cfg, chatId, "⚠️ Не удалось кикнуть участника (проверьте права администратора у бота).", threadOpts);
        return true;
      }
      await callTelegramApi(cfg, "unbanChatMember", {
        chat_id: chatId,
        user_id: Number(targetId) || targetId,
        only_if_banned: true,
      });
      await sendTelegramMessage(cfg, chatId, `👢 ${targetName} исключён(а) из группы.\nПричина: ${reason}`, threadOpts);
      return true;
    }

    if (modAction === "warn") {
      const reason = resolved.restText || "нарушение правил";
      const profile = (await getMemberProfile(env, chatId, targetId)) || createEmptyMemberProfile(targetId, target);
      profile.warns.push({ reason, by: userId, at: Date.now() });
      profile.totalWarns = Number(profile.totalWarns || 0) + 1;
      await incrementChatStat(env, chatId, "warns", 1);

      if (profile.warns.length >= WARN_LIMIT) {
        const untilDate = Math.floor(Date.now() / 1000) + AUTO_MUTE_SECONDS;
        const muteRes = await callTelegramApi(cfg, "restrictChatMember", {
          chat_id: chatId,
          user_id: Number(targetId) || targetId,
          permissions: FULL_MUTE_PERMISSIONS,
          until_date: untilDate,
        });
        profile.warns = [];
        if (muteRes.ok) {
          profile.mutesCount = Number(profile.mutesCount || 0) + 1;
          await incrementChatStat(env, chatId, "mutes", 1);
        }
        await saveMemberProfile(env, chatId, profile);
        await sendTelegramMessage(
          cfg,
          chatId,
          `⚠️ ${targetName} получил(а) ${WARN_LIMIT}/${WARN_LIMIT} предупреждений (последнее: ${reason}).\n` +
            (muteRes.ok
              ? `🔇 Автоматическое наказание: мут на 24 часа.`
              : `⚠️ Достигнут лимит варнов (не удалось применить авто-мут — проверьте права бота).`),
          threadOpts
        );
        return true;
      }

      await saveMemberProfile(env, chatId, profile);
      await sendTelegramMessage(
        cfg,
        chatId,
        `⚠️ ${targetName} получил(а) предупреждение (${profile.warns.length}/${WARN_LIMIT}).\nПричина: ${reason}`,
        threadOpts
      );
      return true;
    }

    if (modAction === "unwarn") {
      const profile = (await getMemberProfile(env, chatId, targetId)) || createEmptyMemberProfile(targetId, target);
      if (profile.warns.length === 0) {
        await sendTelegramMessage(cfg, chatId, `У ${targetName} и так 0/${WARN_LIMIT} предупреждений.`, threadOpts);
        return true;
      }
      profile.warns.pop();
      await saveMemberProfile(env, chatId, profile);
      await sendTelegramMessage(
        cfg,
        chatId,
        `✅ С ${targetName} снято 1 предупреждение (осталось: ${profile.warns.length}/${WARN_LIMIT}).`,
        threadOpts
      );
      return true;
    }
  }

  // 8. ИИ-ассистент в группе (упоминание @username, reply на бота или обращение «бот»)
  const aiTrigger = detectAiGroupTrigger(cfg, msg, rawText);
  if (aiTrigger.triggered) {
    const aiReply = await askGeminiAssistant(cfg, aiTrigger.query, aiTrigger.replyContext || "");
    const textToSend = aiReply || buildLocalPlatformHelpFallback(aiTrigger.query);
    await sendTelegramMessage(cfg, chatId, textToSend, {
      ...threadOpts,
      replyToMessageId: msg.message_id || null,
    });
    return true;
  }

  return false;
}
