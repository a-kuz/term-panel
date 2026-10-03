# term-panel

`server.js` — веб-панель tmux-сессий (launchd `online.a-kuz.term-panel`, туннель `term-tunnel`).
`bot.js` + `bot/` — Telegram-бот @akuz_claude_laptop_bot (launchd `online.a-kuz.term-bot`, плист — `term-bot.plist`, лог `bot.log`).

## Бот

- Настройки в `bot.env` (не в git); значения из файла перекрывают переменные окружения: в `~/.config/secrets.env` есть свой `BOT_TOKEN`.
- Тема = ключ `<chat>_<thread>` в `run/bot-state.json`; tmux-сессия `cc-<thread>` для группы (видна в панели), `cc-u<chat>_<thread>` для лички.
- claude запускается через `$SHELL -ilc` (функция `claude` из `.zshrc` подставляет `--settings`), хуки бота подключаются `--plugin-dir cc-plugin`, а не `--settings`.
- Хуки пишут `<ключ>\t<JSON>` в `run/hooks.log`; ответы бот читает из jsonl-транскрипта, где текст появляется целыми блоками, токенов по ходу нет ни там, ни на экране TUI.
- `/attach` берёт живые сессии из `~/.claude/sessions/<pid>.json` (`sessionId`, `tmux`, `status: busy`).
- `sendMessageDraft` и темы в личке работают только при включённом Threaded Mode в мини-приложении @BotFather.
- Право `can_manage_topics` в группе MCP telegram-user выдать не умеет, выдавалось через Telethon `EditAdminRequest`.
