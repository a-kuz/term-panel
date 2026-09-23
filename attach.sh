#!/bin/sh
# ttyd запускает этот скрипт с именем сессии из ?arg= и подключает браузер к ней.
case "$1" in
  ''|*[!A-Za-z0-9_.-]*) echo "bad session name" >&2; exit 2 ;;
esac
tmux has-session -t "=$1" 2>/dev/null || { echo "сессии $1 нет" >&2; sleep 3; exit 1; }
exec tmux attach-session -t "=$1"
