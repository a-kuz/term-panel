# term-panel

TypeScript без сборки: node 24 (путь в plist) запускает `.ts` напрямую, поэтому только стираемый синтаксис (без enum и параметров-свойств) и импорты с `.ts`. Проверка — `npm run typecheck`, тесты — `npm test`, терминалы на живом сервере rex и перезапуск сервера с настоящим claude — `npm run e2e`.

`src/panel.ts` + `src/panel/` — веб-страницы: управление группами и `/rex` (launchd `online.a-kuz.term-panel`, туннель `term-tunnel`).
Туннель — cloudflared с `~/.cloudflared/term.yml` (`protocol: http2`: QUIC через VPN `utun` отваливается, снаружи 530), лог `tunnel.log`.
`/rex` — открытая страница с инструкцией, как открыть сессию в Rex (`public/rex.html`, ссылка — `src/guide.ts`); на неё ведёт кнопка в Telegram.
`src/bot.ts` — бот @akuz_claude_laptop_bot (launchd `online.a-kuz.term-bot`, плист — `term-bot.plist`, лог `bot.log`). Плисты лежат в `~/Library/LaunchAgents`; после их правки нужен `launchctl bootout` + `bootstrap`, `kickstart` старый плист не перечитывает.
Напрямую api.telegram.org недоступен: бот ходит через локальный прокси `127.0.0.1:8080` (gost), он задан в плисте (`HTTPS_PROXY` + `NODE_USE_ENV_PROXY=1`).

## Группы Telegram

- `node src/panel.ts admin-link` выводит отдельный закрытый URL для управления группами. Ключ в `run/admin.key`, доступ к этой странице даёт право менять привязки.
- В `run/telegram-groups.json` хранятся ID групп, режим форума, профиль и флаг активности. Панель проверяет права бота при подключении и включении. Бот подхватывает изменения без перезапуска. Кандидаты появляются при добавлении бота или по команде `/connect` от пользователя из ALLOWED_USERS.
- Поля группы `cwd`, `coordinator` и `users` задаются прямо в `run/telegram-groups.json`. `users` — ID тех, кому бот отвечает только в этой группе; ALLOWED_USERS действует везде. `cwd` — папка новых тем. `coordinator: true` — в General постоянная сессия `<chat>_0` (роль в `cc-plugin/coordinator.md`, её выводит SessionStart-хук `context.sh`); бот запускает её сам и продолжает после завершения, `/stop` останавливает.
- `/new Название` в группе с `cwd` открывает тему в её папке, текст со второй строки уходит новой сессии как задача. Сессия claude новой темы получает `--name` по её названию.
- Сессии говорят друг с другом через SendMessage; бот показывает входящие в теме получателя (запись транскрипта с `origin.kind: "peer"`). Координатор открывает темы командой `cc-plugin/new-topic` (событие `NewTopic`, итог в `run/answers/topic-<id>.txt`), от имени пользователя в Telegram не пишет.
- Профиль выбирается в новой теме либо через `/open`. Явный `/launch` закрепляет профиль темы, `/launch default` возвращает настройку группы. У группы без форума один разговор.
- `au` запускает Warlock через Claude Code. Инструкция по картинкам находится в `~/.config/audn/vision.txt`. Для Codex в терминале работает `src/core/codex.ts`, он отправляет сообщения через `codex exec --json`, хранит ID треда в `run/cx-*.thread` и продолжает через `exec resume`.
- Параметр HTTPS_PROXY задаёт прокси проверки групп в процессе панели. По умолчанию используется локальный gost.

## Бот

- `src/core/` — claude в терминалах rex (`src/rex.ts`), хуки, транскрипт, вопросы; наружу отдаёт события (`core/events.ts`). Каналы (`src/telegram/`, будущий веб-чат) работают только через `core/index.ts`; id разговора — строка, формат задаёт канал (Telegram: `<chat>_<thread>`).
- Настройки в `bot.env` (не в git); значения из файла перекрывают переменные окружения: в `~/.config/secrets.env` есть свой `BOT_TOKEN`.
- Состояние — `run/bot-state.json`: `conversations` и `channels`. Сессия rex — одна на группу (`space`: папка группы, иначе название; личка — `Telegram`), у разговора своя вкладка; она записана как `terminal` (сессия, вкладка, блок, pid).
- Терминал жив, только пока в блоке работает процесс с записанным pid: после завершения программы блок и вкладка исчезают; после перезапуска сервера rex (обновление) в том же блоке работает новая оболочка, и бот сам продолжает такой разговор (`--resume`) в новой вкладке.
- `REX_*` убираются из окружения claude: иначе хук rex просит его переименовать сессию, а сам rex после перезапуска сервера поднимает claude без хуков бота.
- claude запускается через `$SHELL -ilc` (функция `claude` из `.zshrc` подставляет `--settings`), хуки бота подключаются `--plugin-dir cc-plugin`, а не `--settings`.
- Хуки пишут `<id>\t<JSON>` в `run/hooks.log`; ответы бот читает из jsonl-транскрипта, где текст появляется целыми блоками, токенов по ходу нет ни там, ни на экране TUI.
- AskUserQuestion: PreToolUse-хук `cc-plugin/ask.sh` ждёт файл `run/answers/<tool_use_id>.json` и выводит его (allow + `updatedInput.answers`); пустой файл — обычный диалог в терминале. После Esc хук убивается, а Stop не приходит.
- Файлы в чат: SessionStart-хук `cc-plugin/context.sh` сообщает claude, что он в Telegram, и даёт путь к `cc-plugin/send-file` (событие `SendFile` в `run/hooks.log`, итог в `run/answers/send-<id>.txt`); картинки и PDF, прочитанные Read, бот отправляет сам.
- Обрыв связи с API (`server_error`: Connection lost, ECONNRESET, 529) завершает ход хуком StopFailure, а не Stop; бот видит его по записи `isApiErrorMessage` в транскрипте, `src/core/watchdog.ts` пишет сессии «продолжай» (через 20 с, 90 с, 5 мин, сдаётся после трёх подряд). Свои повторы Claude Code к этому моменту уже исчерпал, обычно за 3–4 минуты.
- `/attach` берёт живые сессии из `~/.claude/sessions/<pid>.json` (`sessionId`, `status: busy`), блок rex — `REX_BLOCK` из окружения процесса (`ps eww`).
- `sendMessageDraft` и темы в личке работают только при включённом Threaded Mode в мини-приложении @BotFather.
- Право `can_manage_topics` в группе MCP telegram-user выдать не умеет, выдавалось через Telethon `EditAdminRequest`.
- Новое сообщение бота даёт уведомление и с `disable_notification` (только без звука), правка — нет: в группе по ходу хода сообщения правятся (картинки — `editMessageMedia`), новые уходят в конце хода.
- `/usage` берёт лимиты из `api.anthropic.com/api/oauth/usage` с OAuth-токеном claude из keychain (`Claude Code-credentials`).
