# Скриншоты для автопостинга обновлений DARKVAULT

Положите сюда 2–4 актуальных скриншота игры (`.png`, `.jpg`, `.jpeg` или `.webp`), например:

- `01_dungeon_noir.png`
- `02_combat_boss.png`
- `03_artifacts_hud.png`

Скрипт `scripts/announce_release.mjs` автоматически находит до 4 изображений в папке `screenshots/` (а также проверяет `assets/screenshots/` и `docs/screenshots/`) и прикрепляет их к постам релиза в Telegram-канале (`sendMediaGroup`) и на стене сообщества ВКонтакте (`wall.post`).

Если изображений нет, публикация корректно уйдёт в текстовом виде со ссылками на itch.io, GitHub Releases и сайт.
