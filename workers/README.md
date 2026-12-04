# Боты DARKVAULT («Подземелье Тьмы») для Cloudflare Workers

Готовые автономные ES-модули без внешних зависимостей для **Telegram Bot API** и **ВКонтакте Callback API** с поддержкой **Cloudflare KV** (сохранение состояния «Баг или идея» с TTL 30 мин и дедупликация повторных событий), флага модерации `BOT_REQUIRE_MODERATION` и ИИ-ответов на **Gemini API**.

## Состав файлов

- `workers/tg/index.js` и `workers/tg/wrangler.toml` — Telegram-бот (`@darkvault_assistant_bot`, админ `7119488676`, webhook `https://darkvaultassistantbot.maksimpoliebko100.workers.dev/`)
- `workers/vk/index.js` и `workers/vk/wrangler.toml` — ВК-бот (группа `243946710`, подтверждение `0375280e`, админ `886852151`)
- `workers/telegram/worker.js` и `workers/vk/worker.js` — обёртки совместимости, реэкспортирующие основные модули

## 1. Подготовка Cloudflare KV (опционально)

Без KV боты работают сразу (используют резервное хранилище в памяти изолята). Для надёжного хранения состояния ожидания баг-репортов и защиты от дублей создайте KV namespace:

```bash
npx wrangler kv namespace create BOT_KV
```

Скопируйте полученный `id` в `[[kv_namespaces]]` внутри `workers/tg/wrangler.toml` и `workers/vk/wrangler.toml`.

## 2. Деплой Telegram-бота

```bash
cd workers/tg
npx wrangler secret put TELEGRAM_BOT_TOKEN
npx wrangler secret put TELEGRAM_WEBHOOK_SECRET    # опционально
npx wrangler secret put TELEGRAM_CHANNEL_ID        # опционально (@username или -100...)
npx wrangler secret put GEMINI_API_KEY             # опционально
npx wrangler deploy
```

После деплоя привяжите webhook в Telegram (если не обновляется автоматически):

```bash
curl -X POST "https://api.telegram.org/bot<TELEGRAM_BOT_TOKEN>/setWebhook" \
  -H "Content-Type: application/json" \
  -d '{
    "url": "https://darkvaultassistantbot.maksimpoliebko100.workers.dev/",
    "secret_token": "<TELEGRAM_WEBHOOK_SECRET>"
  }'
```

## 3. Деплой ВК-бота (VK Callback API)

```bash
cd workers/vk
npx wrangler secret put VK_GROUP_TOKEN
npx wrangler secret put VK_SECRET
npx wrangler secret put GEMINI_API_KEY             # опционально
npx wrangler deploy
```

В настройках сообщества ВКонтакте (`https://vk.com/club243946710` → **Управление** → **Работа с API** → **Callback API**):
1. Укажите URL воркера (`https://darkvault-vk-bot.<your-subdomain>.workers.dev`).
2. Задайте **Секретный ключ** (тот же, что в `VK_SECRET`).
3. Нажмите **Подтвердить** — воркер автоматически вернёт `0375280e` (`VK_CONFIRMATION`).
4. В разделе **Типы событий** включите как минимум **Входящие сообщения (`message_new`)** и **Действия с сообщениями (`message_event`)**.
5. В разделе **Сообщения → Настройки для бота** включите возможности ботов.
