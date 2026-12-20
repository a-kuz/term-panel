// Терминалы rex на живом сервере: вкладки в общей сессии, ввод, завершение программы. Всё созданное здесь же закрывается.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { REX_BIN } from "../src/config.ts";
import { capture, closeTerminal, createTerminal, isRunning, paste, renameTerminal, sendKeys, type Terminal } from "../src/rex.ts";
import { sleep } from "../src/util.ts";

const READER = `
import os,sys,tty,select,time
tty.setraw(0)
def w(s): sys.stdout.write(s+"\\r\\n"); sys.stdout.flush()
w("\\x1b[?2004hREADY conv=%s size=%s" % (os.environ.get("CCBOT_CONV"), tuple(os.get_terminal_size())))
end=time.time()+30
while time.time()<end:
    if select.select([0],[],[],0.2)[0]:
        b=os.read(0,65536); w("GOT %d %r" % (len(b), b[:60]))
        if b==b"\\x04": break
`;
const SPACE = `rex-e2e-${process.pid}`;
const rex = (...args: string[]) => execFileSync(REX_BIN, args, { encoding: "utf8" });
const windows = (session: string) => (JSON.parse(rex("api", "call", "-s", session, "session.list_blocks", "{}")).blocks ?? []).length as number;

async function until(what: string, check: () => Promise<boolean>): Promise<void> {
  const started = Date.now();
  while (!(await check())) {
    if (Date.now() - started > 4000) throw new Error(`не дождался: ${what}`);
    await sleep(50);
  }
  console.log(`✓ ${what} (${Date.now() - started} мс)`);
}

const open = (label: string) =>
  createTerminal({ space: SPACE, label, cwd: "/tmp", env: { CCBOT_CONV: "-100_5" }, columns: 60, rows: 50, command: ["python3", "-c", READER] });

const made: Terminal[] = [];
try {
  const [a, b] = await Promise.all([open("первая"), open("вторая")]);
  made.push(a, b);
  assert.equal(a.session, b.session, "параллельные запуски открывают вкладки в одной сессии");
  assert.notEqual(a.window, b.window);
  console.log("✓ две вкладки в одной сессии");
  const shows = (s: string) => async () => (await capture(a.block, 60)).includes(s);
  await until("окружение и размер", shows("READY conv=-100_5 size=(60, 50)"));
  await paste(a.block, "раз\nдва");
  await until("многострочный ввод — одна вставка", shows("\\x1b[200~"));
  await until("после вставки Enter", shows("GOT 1 b'\\r'"));
  await sendKeys(a.block, ["S-Tab", "1"]);
  await until("S-Tab и цифра текстом", shows("b'1'"));
  await renameTerminal(a, "Слоты «час»");
  assert.ok(rex("api", "call", "-s", a.session, "session.list_blocks", "{}").length > 0);
  assert.equal(await isRunning(a), true);
  assert.equal(await isRunning({ ...a, pid: 1 }), false, "чужой процесс в блоке — не наш терминал");
  await sendKeys(a.block, ["C-d"]);
  await until("завершившаяся программа не считается живой", async () => !(await isRunning(a)));
  await closeTerminal(a);
  assert.equal(windows(a.session), 1, "осталась только вторая вкладка");
  await closeTerminal(b);
  await closeTerminal(b);
  console.log("✓ закрытие вкладок, повторное — не ошибка");
} finally {
  for (const t of made) await closeTerminal(t).catch(() => {});
  if (made[0]) rex("kill", made[0].session);
}
