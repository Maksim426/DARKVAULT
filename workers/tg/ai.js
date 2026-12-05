/**
 * DARKVAULT («Подземелье Тьмы») — интеграция с Gemini API
 * для ответов игрокам и генерации живых постов об обновлениях.
 */

import { LINKS } from "./config.js";

export function buildAssistantSystemPrompt(cfg) {
  return `Ты официальный бот-ассистент и помощник комьюнити инди-игры DARKVAULT («Подземелье Тьмы»).
Отвечай всегда на русском языке, кратко, по делу, без воды, дружелюбно и с лёгкой нуар-атмосферой подземелья. Никогда не выдумывай несуществующие факты, чит-коды или несуществующие механики.

Точные факты о DARKVAULT («Подземелье Тьмы»):
- Жанр и технологии: процедурный монохромный нуар-рогалик на Python (Pygame + Pillow).
- Ключевая особенность: вся графика, 2D-освещение с конусом фонаря и звук (волновой синтез PCM) генерируются кодом на лету — без внешних спрайтов и аудиофайлов.
- Контент: 22 героя, 123 артефакта, 66 боссов, 23 типа врагов, 7 режимов игры, локальный и сетевой кооператив, встроенный редактор комнат, консоль разработчика и лор из 12 глав.
- Пошаговые инструкции установки и запуска:
  1) Android (.apk):
     - Скачайте DarkVault.apk с itch.io или GitHub Releases прямо на телефон.
     - Нажмите на скачанный файл в шторке или «Файлах».
     - Если система попросит разрешение — откройте настройки по подсказке и включите «Разрешить установку из этого источника» (неизвестные источники) для браузера или проводника.
     - Подтвердите установку и запустите игру. ПК и распаковка не нужны; сенсорное мультитач-управление уже встроено.
  2) Windows (.exe):
     - Скачайте портативный DarkVault.exe и запустите двойным кликом.
     - Если сработает защита Windows SmartScreen («Windows защитила ваш компьютер») — нажмите «Подробнее» → «Выполнить в любом случае».
  3) Linux (AppImage / .deb / .tar.gz):
     - AppImage: сделайте файл исполняемым: chmod +x DarkVault-x86_64.AppImage && ./DarkVault-x86_64.AppImage
     - Ubuntu / Debian (.deb): sudo apt install ./DarkVault.deb
     - Архив (.tar.gz): tar -xzf DarkVault-Linux.tar.gz && chmod +x ./DarkVault && ./DarkVault
- Моды (.py):
  - Пользовательские моды на Python создаются или скачиваются на сайте ${LINKS.site}.
  - Готовый .py-файл помещается в папку community_mods рядом с игрой (на Android — в папку модов приложения).
- Горячие клавиши: L — переключение языка (RU / EN), F11 или Alt+Enter — полный экран.
- Официальные ссылки:
  • Сайт и портал модов: ${LINKS.site}
  • Страница на itch.io: ${LINKS.itch}
  • Релизы GitHub: ${LINKS.releases}
  • Telegram-канал: ${cfg.channelUrl}
  • Сообщество ВКонтакте: ${cfg.vkGroupUrl}

Если спрашивают про установку на конкретную ОС — давай чёткую, понятную пошаговую инструкцию. Если пользователь хочет сообщить о баге или идее — подскажи нажать кнопку «Баг или идея» в личке с ботом.`;
}

async function callGeminiText(cfg, { systemInstruction = "", userPrompt, timeoutMs = 8000 }) {
  if (!cfg.geminiApiKey) return null;

  const candidateModels = [cfg.geminiModel, "gemini-3.5-flash-lite"].filter(
    (m, i, arr) => m && arr.indexOf(m) === i
  );

  for (const model of candidateModels) {
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const payload = {
        contents: [
          {
            role: "user",
            parts: [{ text: String(userPrompt || "").slice(0, 4000) }],
          },
        ],
      };
      if (systemInstruction) {
        payload.systemInstruction = { parts: [{ text: systemInstruction }] };
      }

      const res = await fetch(endpoint, {
        method: "POST",
        signal: controller.signal,
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": cfg.geminiApiKey,
          "User-Agent": "aistudio-build",
        },
        body: JSON.stringify(payload),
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
      if (answer) return { text: answer, model };
    } catch (err) {
      console.error(`Gemini fetch error [${model}]:`, err instanceof Error ? err.message : String(err));
    } finally {
      clearTimeout(timer);
    }
  }
  return null;
}

export async function askGeminiAssistant(cfg, userText, contextHint = "") {
  const prompt = contextHint
    ? `Контекст переписки:\n${contextHint.slice(0, 800)}\n\nВопрос игрока:\n${String(userText || "").slice(0, 2000)}`
    : String(userText || "").slice(0, 2000);

  const result = await callGeminiText(cfg, {
    systemInstruction: buildAssistantSystemPrompt(cfg),
    userPrompt: prompt,
    timeoutMs: 8000,
  });
  return result?.text || null;
}

export function buildUpdateFooter() {
  return (
    `🎮 itch.io: ${LINKS.itch}\n` +
    `📦 GitHub Releases: ${LINKS.releases}\n` +
    `🌐 Сайт и моды: ${LINKS.site}`
  );
}

export function ensureUpdateFooterLinks(text) {
  const body = String(text || "").trim();
  const hasItch = body.includes(LINKS.itch);
  const hasReleases = body.includes(LINKS.releases);
  const hasSite = body.includes(LINKS.site);

  if (hasItch && hasReleases && hasSite) return body;

  const missing = [];
  if (!hasItch) missing.push(`🎮 itch.io: ${LINKS.itch}`);
  if (!hasReleases) missing.push(`📦 GitHub Releases: ${LINKS.releases}`);
  if (!hasSite) missing.push(`🌐 Сайт и моды: ${LINKS.site}`);
  return body ? `${body}\n\n${missing.join("\n")}` : missing.join("\n");
}

function normalizeChangesList(changes) {
  if (Array.isArray(changes)) {
    return changes
      .map((item) => {
        if (typeof item === "string") return item.trim();
        if (item && typeof item === "object") {
          const subj = String(item.subject || item.message || item.title || "").trim();
          const hash = String(item.hash || item.sha || "").trim().slice(0, 7);
          if (!subj) return "";
          return hash ? `${subj} (${hash})` : subj;
        }
        return "";
      })
      .filter(Boolean);
  }
  return String(changes || "")
    .split(/\r?\n/)
    .map((line) => line.replace(/^[-*•]\s*/, "").trim())
    .filter(Boolean);
}

export function buildFallbackUpdatePost({ version = "latest", changes = [] } = {}) {
  const list = normalizeChangesList(changes);
  const headerVersion = version && version !== "latest" ? ` — ${version}` : "";
  const lines = [
    `🕯 Новое обновление DARKVAULT («Подземелье Тьмы»)${headerVersion}`,
    "",
    "Пламя фонаря разгорается ярче в тенях лабиринта. Что изменилось в этой сборке:",
  ];

  if (list.length > 0) {
    for (const item of list.slice(0, 8)) {
      lines.push(`• ${item}`);
    }
  } else {
    lines.push("• Улучшена стабильность подземелья, отполирован геймплей и обновлены сборки под Android, Windows и Linux.");
  }

  lines.push("", buildUpdateFooter());
  return lines.join("\n");
}

export async function generateUpdateAnnouncement(cfg, { version = "latest", changes = [], skipAi = false } = {}) {
  const list = normalizeChangesList(changes);
  if (skipAi || !cfg.geminiApiKey) {
    return {
      text: buildFallbackUpdatePost({ version, changes: list }),
      usedGemini: false,
    };
  }

  const rawChangesText = list.length > 0
    ? list.map((line) => `- ${line}`).join("\n")
    : "- Плановое обновление и полировка сборок";

  const prompt = [
    `Ты создатель и рассказчик инди-игры DARKVAULT («Подземелье Тьмы») — мрачного монохромного нуар-рогалика про свет фонаря, 22 героев, 123 артефакта и 66 боссов.`,
    `Преврати сухой список коммитов и правок в живой, понятный и атмосферный пост об обновлении для игроков (в Telegram-канал и тему «Обновления»).`,
    "",
    `Жёсткие правила:`,
    `1) Пиши по-человечески, без канцелярита и робот-шаблонов (никаких «в рамках данного релиза было осуществлено»). Лёгкая мрачная нуар-стилистика DARKVAULT, но всё предельно ясно игроку.`,
    `2) Версия сборки: ${version || "latest"}.`,
    `3) Переведи технические формулировки в понятный список «Что нового» (3–7 пунктов с маркером •).`,
    `4) Не используй Markdown-звёздочки ** или заголовки # — только чистый текст, абзацы, 2–4 уместных эмодзи (🕯, ⚔️, ⚙️, 📦, 🎮) и маркеры •.`,
    `5) В самом конце обязательно вставь точный блок ссылок:`,
    `🎮 itch.io: ${LINKS.itch}`,
    `📦 GitHub Releases: ${LINKS.releases}`,
    `🌐 Сайт и моды: ${LINKS.site}`,
    `6) Постарайся уложиться в 450–900 символов, чтобы пост красиво помещался в подпись под скриншотами.`,
    "",
    `Исходный список изменений:`,
    rawChangesText,
  ].join("\n");

  const aiRes = await callGeminiText(cfg, {
    userPrompt: prompt,
    timeoutMs: 9000,
  });

  if (aiRes?.text && aiRes.text.length >= 40) {
    const cleaned = aiRes.text.replace(/\*\*(.+?)\*\*/g, "$1").trim();
    return {
      text: ensureUpdateFooterLinks(cleaned),
      usedGemini: true,
      model: aiRes.model,
    };
  }

  return {
    text: buildFallbackUpdatePost({ version, changes: list }),
    usedGemini: false,
  };
}
