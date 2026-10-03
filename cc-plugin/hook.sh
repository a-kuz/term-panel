#!/bin/sh
# Строка события в журнал бота: <тема>\t<JSON хука>. Переменные задаёт bot.js при запуске tmux-сессии.
[ -n "$TGCC_TOPIC" ] && [ -n "$TGCC_EVENTS" ] || exit 0
printf '%s\t%s\n' "$TGCC_TOPIC" "$(tr -d '\n')" >> "$TGCC_EVENTS"
