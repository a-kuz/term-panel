// Разбор экрана claude в терминале.

export interface MenuOption {
  n: string;
  label: string;
}

// Пункты меню «1. …», «❯ 2. …» внизу экрана.
export function menuOptions(screen: string): MenuOption[] {
  const options: MenuOption[] = [];
  for (const line of screen.split("\n").slice(-25)) {
    const m = line.match(/^\s*(?:[❯›>]\s*)?(\d)\.\s+(.+?)\s*$/);
    if (m && !options.some((o) => o.n === m[1])) options.push({ n: m[1], label: m[2].replace(/\s{2,}/g, " · ") });
  }
  return options;
}

// Последний «❯» на экране — поле ввода, а при открытом меню — пронумерованный пункт под курсором.
export function menuOpen(screen: string): boolean {
  const cursor = screen.split("\n").findLast((l) => /^\s*❯/.test(l));
  return !!cursor && /^\s*❯\s*\d\.\s/.test(cursor);
}

// Строка статуса хода, например «Determining… (7s · ↓ 78 tokens)».
export function statusLine(screen: string): string | null {
  for (const line of screen.split("\n").reverse()) {
    const m = line.match(/^\s*[✻·✽✢✶]\s+(\S.*…\s*\(.+\))\s*$/u);
    if (m) return m[1];
  }
  return null;
}
