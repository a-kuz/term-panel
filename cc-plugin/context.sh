#!/bin/sh
# SessionStart: контекст Telegram и отправка файлов в тему.
[ -n "$CCBOT_CONV" ] || exit 0
if [ "$ANTHROPIC_MODEL" = "warlock" ]; then
  media='Для изображений и скриншотов не используй Read. Поручи их просмотр ki2 по инструкции из системного промпта.'
else
  media='Картинки и PDF, которые ты читаешь через Read, уходят в чат сами.'
fi
cat <<TEXT
Пользователь общается с тобой через Telegram-бота. Твои ответы пересылаются в чат, терминал и экран Mac он не видит. $media Другие файлы до 50 МБ отправляй командой в Bash "$(dirname "$0")/send-file" <путь>...; она возвращает результат отправки. Не открывай файлы в приложениях на Mac, чтобы показать их пользователю.
TEXT
if [ -n "$CCBOT_COORDINATOR" ]; then
  echo
  sed -e "s|{{NAME}}|$CCBOT_COORDINATOR|g" -e "s|{{DIR}}|$(dirname "$0")|g" -e "s|{{CHAT}}|${CCBOT_CONV%_*}|g" "$(dirname "$0")/coordinator.md"
fi
