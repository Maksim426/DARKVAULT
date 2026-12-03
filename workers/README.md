# Боты DARKVAULT («Подземелье Тьмы») для Cloudflare Workers

Готовые автономные ES-модули без внешних зависимостей для **Telegram Bot API** и **ВКонтакте Callback API** с поддержкой **Cloudflare KV** (сохранение состояния «Баг или идея» с TTL 30 мин и дедупликация повторных событий) и опционального ИИ-ассистента на **Gemini API**.

## Состав файлов

- `workers/telegram/worker.js` и `workers/telegram/wrangler.toml` — Telegram-бот
- `workers/vk/worker.js` и `workers/vk/wrangler.toml` — ВК-бот (группа `243946710`, админ `886852151`)

## 1. Подготовка Cloudflare KV (опционально)

Без KV боты работают сразу (используют резервное хранилище в памяти изолята). Для надёжного хранения состояния ожидания баг-репортов и защиты от дублей создайте KV namespace:

```bash
npx wrangler kv namespace create BOT_KV
```

Скопируйте полученный `id` в `[[kv_namespaces]]` внутри `workers/telegram/wrangler.toml` и `workers/vk/wrangler.toml` (можно использовать один общий или два разных namespace с binding `BOT_KV`).

## 2. Деплой Telegram-бота

```bash
cd workers/telegram
npx wrangler secret put BOT_TOKEN
npx wrangler secret put ADMIN_ID
# Опционально:
npx wrangler secret put WEBHOOK_SECRET
npx wrangler secret put GEMINI_API_KEY
npx wrangler deploy
```

После деплоя привяжите webhook в Telegram (подставьте ваш URL воркера, `BOT_TOKEN` и `WEBHOOK_SECRET`):

```bash
curl -X POST "https://api.telegram.org/bot<BOT_TOKEN>/setWebhook" \
  -H "Content-Type: application/json" \
  -d '{
    "url": "https://darkvault-telegram-bot.<your-subdomain>.workers.dev",
    "secret_token": "<WEBHOOK_SECRET>"
  }'
```

## 3. Деплой ВК-бота (VK Callback API)

```bash
cd workers/vk
npx wrangler secret put VK_GROUP_TOKEN
npx wrangler secret put VK_SECRET
# Опционально:
npx wrangler secret put GEMINI_API_KEY
npx wrangler deploy
```

В настройках сообщества ВКонтакте (`https://vk.com/club243946710` → **Управление** → **Работа с API** → **Callback API**):
1. Укажите URL воркера (`https://darkvault-vk-bot.<your-subdomain>.workers.dev`).
2. Задайте **Секретный ключ** (тот же, что в `VK_SECRET`).
3. Нажмите **Подтвердить** — воркер автоматически вернёт `0375280e` (`VK_CONFIRMATION`).
4. В разделе **Типы событий** включите как минимум **Входящие сообщения (`message_new`)** и **Действия с сообщениями (`message_event`)**.
5. В разделе **Сообщения → Настройки для бота** включите возможности ботов.
