"""Список чатов аккаунта пользователя одной JSON-строкой: [{"id", "name", "kind", "username"}]. Только чтение."""
import asyncio, json, os, sys

from telethon import TelegramClient
from telethon.sessions import StringSession


def kind(dialog):
    if dialog.is_user:
        return 'bot' if getattr(dialog.entity, 'bot', False) else 'user'
    return 'group' if dialog.is_group else 'channel'


async def main():
    with open(os.path.expanduser('~/.claude.json')) as f:
        env = json.load(f)['mcpServers']['telegram-user']['env']
    client = TelegramClient(StringSession(env['TELEGRAM_SESSION_STRING']), int(env['TELEGRAM_API_ID']), env['TELEGRAM_API_HASH'],
                            auto_reconnect=False, connection_retries=1, timeout=15, receive_updates=False)
    await client.connect()
    try:
        if not await client.is_user_authorized():
            sys.exit('сессия telegram-user не авторизована')
        rows = [{'id': d.id, 'name': d.name or str(d.id), 'kind': kind(d), 'username': getattr(d.entity, 'username', None)}
                async for d in client.iter_dialogs()]
        print(json.dumps(rows, ensure_ascii=False))
    finally:
        await client.disconnect()


asyncio.run(main())
