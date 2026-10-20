#!/bin/sh
# AskUserQuestion: вопрос уходит боту строкой в журнал, ответ бот кладёт в $CCBOT_ANSWERS/<tool_use_id>.json
# готовым выводом хука. Пустой файл — отвечать в терминале: хук молчит, claude показывает свой диалог.
[ -n "$CCBOT_CONV" ] && [ -n "$CCBOT_HOOKS" ] && [ -n "$CCBOT_ANSWERS" ] || exit 0
input=$(tr -d '\n')
id=$(printf '%s' "$input" | sed -n 's/.*"tool_use_id" *: *"\([A-Za-z0-9_-]*\)".*/\1/p')
[ -n "$id" ] || exit 0
answer="$CCBOT_ANSWERS/$id.json"
printf '%s\t%s\n' "$CCBOT_CONV" "$input" >> "$CCBOT_HOOKS"
while [ ! -f "$answer" ]; do sleep 0.5; done
cat "$answer"
rm -f "$answer"
