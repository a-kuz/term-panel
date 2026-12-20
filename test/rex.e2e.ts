// Терминал rex на живом сервере: ввод, размер, завершение программы. Сессии создаются и закрываются здесь же.
import assert from "node:assert/strict";
import { capture, createTerminal, isRunning, killSession, paste, renameSession, sendKeys, sessionLabel, type Terminal } from "../src/rex.ts";
import { sleep } from "../src/util.ts";

const READER = `
import os,sys,tty,select,time
tty.setraw(0)
def w(s): sys.stdout.write(s+"\\r\\n"); sys.stdout.flush()
w("\\x1b[?2004hREADY conv=%s rex=%s" % (os.environ.get("CCBOT_CONV"), os.environ.get("CCBOT_EMPTY")))
end=time.time()+30
while time.time()<end:
    if select.select([0],[],[],0.2)[0]:
        b=os.read(0,65536); w("GOT %d %r" % (len(b), b[:60]))
        if b==b"\\x04": break
`;

async function until(what: string, check: () => Promise<boolean>): Promise<void> {
  const started = Date.now();
  while (!(await check())) {
    if (Date.now() - started > 4000) throw new Error(`не дождался: ${what}`);
    await sleep(50);
  }
  console.log(`✓ ${what} (${Date.now() - started} мс)`);
}

const open = (label: string, command: string[]) =>
  createTerminal({ label, cwd: "/tmp", env: { CCBOT_CONV: "-100_5", CCBOT_EMPTY: "" }, columns: 60, rows: 50, command });

let t: Terminal | undefined;
try {
  t = await open("rex-e2e", ["python3", "-c", READER]);
  const block = t.block;
  const shows = (s: string) => async () => (await capture(block, 60)).includes(s);
  await until("переменные окружения доходят", shows("READY conv=-100_5 rex="));
  await paste(block, "раз\nдва");
  await until("многострочный ввод — одна вставка", shows("\\x1b[200~"));
  await until("после вставки Enter", shows("GOT 1 b'\\r'"));
  await sendKeys(block, ["S-Tab", "1"]);
  await until("S-Tab", shows("\\x1b[Z"));
  await until("цифра текстом", shows("b'1'"));
  await renameSession(block, "Слоты «час»");
  assert.equal(await sessionLabel(block), "Слоты «час»");
  assert.equal(await isRunning(t), true);
  assert.equal(await isRunning({ ...t, pid: 1 }), false, "чужой процесс в блоке — не наш терминал");
  await sendKeys(block, ["C-d"]);
  await until("завершившаяся программа не считается живой", async () => !(await isRunning(t!)));
  await killSession(t.session);
  await assert.rejects(sessionLabel(t.session), "сессия осталась в списке");
  await killSession(t.session);
  console.log("✓ повторное закрытие не ошибка");
} finally {
  if (t) await killSession(t.session);
}
