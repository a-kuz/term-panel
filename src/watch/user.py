"""Новые сообщения чатов аккаунта пользователя (только чтение), по JSON-строке на сообщение в stdout.

Первая строка stdin: {"<chat>": <последний известный id или null>}. По каждому чату сначала печатается
{"chat", "top"}: id последнего сообщения на момент запуска. {"error"} — состояние соединения (null — есть связь),
{"chat", "error"} — чат не читается. Закрытие stdin завершает процесс.
Update Telegram только будит чтение: сами сообщения берутся из истории после последнего id, поэтому
порядок и полнота одинаковы и для живых сообщений, и для пропущенных за время обрыва.

Соединение прямое, как у telegram-mcp: ключ сессии общий, а один ключ с двух IP Telegram отзывает.
"""
import asyncio, json, os, sys, threading

from telethon import TelegramClient, errors, events
from telethon.sessions import StringSession

# Проверка истории без update: заодно замечает мёртвое соединение после сна Mac.
IDLE_SECONDS = 300
REQUEST_SECONDS = 60
MEDIA = ('voice', 'video_note', 'sticker', 'gif', 'video', 'audio', 'photo', 'document')


def emit(**row):
    print(json.dumps(row, ensure_ascii=False), flush=True)


def log(text):
    print(f'[watch user] {text}', file=sys.stderr, flush=True)


def media_kind(m):
    if not m.media or m.web_preview:
        return None
    return next((k for k in MEDIA if getattr(m, k, None)), None) or type(m.media).__name__.removeprefix('MessageMedia').lower()


async def fetch(client, chat, last, started):
    if chat not in started:
        top = 0
        async for m in client.iter_messages(chat, limit=1):
            top = m.id
        emit(chat=chat, top=top)
        started.add(chat)
        if last[chat] is None:
            last[chat] = top
    async for m in client.iter_messages(chat, min_id=last[chat], reverse=True):
        if m.action:
            last[chat] = m.id
            continue
        s = await m.get_sender()
        name = ' '.join(filter(None, [getattr(s, 'first_name', None), getattr(s, 'last_name', None)])) or getattr(s, 'title', None) or '?'
        emit(chat=chat, id=m.id, name=name, text=m.message or '', media=media_kind(m), replyTo=m.reply_to_msg_id,
             own=bool(m.out), mentioned=bool(m.mentioned))
        last[chat] = m.id


async def find_chats(client, chats):
    """access_hash личек, каналов и супергрупп приходит только со списком чатов; обычным группам он не нужен."""
    missing = set()
    for chat in chats:
        try:
            await client.get_input_entity(chat)
        except ValueError:
            missing.add(chat)
    if missing:
        async for dialog in client.iter_dialogs():
            missing.discard(dialog.id)
            if not missing:
                break
    return missing


async def session(env, stored, last, started, failed):
    client = TelegramClient(stored, int(env['TELEGRAM_API_ID']), env['TELEGRAM_API_HASH'],
                            auto_reconnect=False, connection_retries=1, timeout=15)
    wake = asyncio.Event()
    changed = set()

    async def on_message(event):
        if event.chat_id in last:
            changed.add(event.chat_id)
            wake.set()

    try:
        await asyncio.wait_for(client.connect(), REQUEST_SECONDS)
        if not await asyncio.wait_for(client.is_user_authorized(), REQUEST_SECONDS):
            sys.exit('[watch user] сессия telegram-user не авторизована')
        client.add_event_handler(on_message, events.NewMessage())
        missing = await asyncio.wait_for(find_chats(client, last), REQUEST_SECONDS)
        changed.update(last)
        log('подключено')
        emit(error=None)
        while client.is_connected():
            wake.clear()
            while changed:
                chat = changed.pop()
                try:
                    await asyncio.wait_for(fetch(client, chat, last, started), REQUEST_SECONDS)
                    if chat in failed:
                        failed.discard(chat)
                        emit(chat=chat, error=None)
                except (errors.RPCError, ValueError) as e:
                    failed.add(chat)
                    log(f'{chat}: {e!r}')
                    emit(chat=chat, error='такого чата у аккаунта нет' if chat in missing else str(e))
            waiting = asyncio.ensure_future(wake.wait())
            await asyncio.wait([waiting, client.disconnected], timeout=IDLE_SECONDS, return_when=asyncio.FIRST_COMPLETED)
            waiting.cancel()
            if not wake.is_set():
                changed.update(last)
    finally:
        await client.disconnect()


async def main(last):
    with open(os.path.expanduser('~/.claude.json')) as f:
        env = json.load(f)['mcpServers']['telegram-user']['env']
    # Один объект на все соединения: в нём остаются найденные access_hash.
    stored = StringSession(env['TELEGRAM_SESSION_STRING'])
    started_chats, failed = set(), set()
    delay = 2
    while True:
        started = asyncio.get_running_loop().time()
        try:
            await session(env, stored, last, started_chats, failed)
            log('соединение закрыто')
            emit(error='соединение с Telegram закрыто, переподключаюсь')
        except (OSError, asyncio.TimeoutError) as e:
            log(f'нет связи: {e!r}')
            emit(error=f'нет связи с Telegram: {e!r}')
        delay = 2 if asyncio.get_running_loop().time() - started > 60 else min(delay * 2, 60)
        await asyncio.sleep(delay)


def exit_with_parent():
    sys.stdin.read()
    os._exit(0)


chats = {int(chat): last for chat, last in json.loads(sys.stdin.readline()).items()}
threading.Thread(target=exit_with_parent, daemon=True).start()
asyncio.run(main(chats))
