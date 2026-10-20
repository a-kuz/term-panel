#!/bin/sh
# Строка события в журнал бота: <id разговора>\t<JSON хука>. Переменные задаёт бот при запуске tmux-сессии.
[ -n "$CCBOT_CONV" ] && [ -n "$CCBOT_HOOKS" ] || exit 0
printf '%s\t%s\n' "$CCBOT_CONV" "$(tr -d '\n')" >> "$CCBOT_HOOKS"
