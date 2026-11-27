import { leagueByKey } from './constants';

export interface Bet {
  id: string;
  date: string;
  commenceTime?: string | null;
  league: string;
  match: string;
  home?: string;
  away?: string;
  outcome: string;
  odds: number;
  userProb?: number;
  betAmt: number;
  hasValue?: boolean;
  /** 'void' = zwrot stawki (push) — np. handicap trafiony dokladnie w linie. */
  result?: 'pending' | 'won' | 'lost' | 'void';
  homeScore?: number;
  awayScore?: number;
  /** Brak pola = pojedynczy (tak wyglada historia sprzed kuponow). */
  kind?: 'single' | 'combo';
  /** Kupon kombo (AKO): pozycje. Kazda rozliczana osobno, kupon z nich wynika. */
  legs?: BetLeg[];
}

/**
 * Jedna pozycja na kuponie kombo. Ma wlasny wynik, bo buk rozlicza noga po
 * nodze: jedna przegrana zabiera caly kupon, a zwrot (push) wypada z mnozenia.
 */
export interface BetLeg {
  matchId?: string;
  league: string;
  match: string;
  home?: string;
  away?: string;
  commenceTime?: string | null;
  outcome: string;
  /** Etykieta typu zapisana przy dodawaniu — np. „Dom -3.5”. */
  label?: string;
  odds: number;
  userProb?: number;
  result?: 'pending' | 'won' | 'lost' | 'void';
  homeScore?: number;
  awayScore?: number;
}

/** Pozycja w budowanym kuponie — jeszcze nie zapisanym w historii. */
export interface CouponLeg extends BetLeg {
  matchId: string;
  label: string;
}

/**
 * Jeden mozliwy typ do obstawienia — wspolny jezyk arkusza zakladu.
 * Zrodlem moze byc kalkulator 1X2 (kursy z listy meczow) albo analiza modelu
 * (dowolny rynek: 1X2, podwojna szansa, suma goli, BTTS).
 */
export interface Pick {
  /** Kanoniczny typ, ten sam co na serwerze: 'home', 'X2', 'over_2.5', 'btts_yes'... */
  type: string;
  label: string;
  odds: number;
  /** Kurs policzony przez nas z 1X2, a nie wzięty wprost od buka. */
  estimated?: boolean;
  /** Prawdopodobienstwo wg modelu — jesli znane, ustawia suwak. */
  prob?: number;
  marketLabel?: string;
  bookmakerName?: string;
  /** Typ przeciwny do propozycji modelu — dla „nie zgadzam sie z tym typem”. */
  counter?: boolean;
}

/**
 * Domyslne typy do obstawienia: 1X2 z kursow meczu (+ podwojna szansa, gdy
 * jest remis). Uzywane i przez kalkulator w arkuszu, i przy wchodzeniu w zaklad
 * z Polecanych — zeby wszedzie byl ten sam zestaw przyciskow.
 */
export function build1x2Picks(match: any): Pick[] {
  const o = match?.odds;
  if (!o) return [];
  const hasDraw = o.draw != null;
  const list: Pick[] = [
    { type: 'home', label: outcomeFullLabel('home'), odds: o.home },
    ...(hasDraw ? [{ type: 'draw', label: outcomeFullLabel('draw'), odds: o.draw }] : []),
    { type: 'away', label: outcomeFullLabel('away'), odds: o.away },
  ];
  if (hasDraw) {
    const dc = (a: number, b: number) => (a * b) / (a + b);
    list.push(
      { type: '1X', label: outcomeFullLabel('1X'), odds: dc(o.home, o.draw), estimated: true },
      { type: '12', label: outcomeFullLabel('12'), odds: dc(o.home, o.away), estimated: true },
      { type: 'X2', label: outcomeFullLabel('X2'), odds: dc(o.draw, o.away), estimated: true },
    );
  }
  return list;
}

/**
 * Kurs danego typu z danych meczu (`/api/odds`): 1X2 wprost od buka, podwojna
 * szansa policzona z 1X2, handicap z listy linii. `null` = nie wiemy
 * (np. suma goli — ta jest tylko w analizie meczu).
 */
export function oddsForOutcome(match: any, outcome: string): { odds: number; estimated?: boolean; bookmakerName?: string } | null {
  const o = match?.odds;
  const sp = parseSpread(outcome);
  if (sp) {
    // Linia moze byc u innego buka niz 1X2 — bierzemy te, ktora faktycznie wisi.
    const line = (match?.spreads || []).find((x: any) => x.side === sp.side && String(x.point) === String(parseFloat(sp.line)));
    return line ? { odds: line.odds, bookmakerName: line.bookmaker } : null;
  }
  if (!o) return null;
  if (outcome === 'home' || outcome === 'draw' || outcome === 'away') {
    const v = o[outcome];
    return v != null ? { odds: v, bookmakerName: o.bookmaker } : null;
  }
  const dcPair: Record<string, string[]> = { '1X': ['home', 'draw'], '12': ['home', 'away'], X2: ['draw', 'away'] };
  if (dcPair[outcome]) {
    const [a, b] = dcPair[outcome].map(k => o[k]);
    if (a == null || b == null) return null;
    return { odds: (a * b) / (a + b), estimated: true };
  }
  return null;
}

/**
 * Typ przeciwny — czyli „co obstawiam, jak nie wierze w propozycje modelu”.
 * Dla handicapu to ta sama linia z drugiej strony (Dallas -3.5 → goscie +3.5),
 * a nie zwykla wygrana rywala. Dla 1X2 w pilce przeciwienstwem „1” jest „X2”,
 * bo remis tez oznacza, ze gospodarz nie wygral.
 */
export function mirrorOutcome(outcome: string, hasDraw: boolean): string | null {
  if (!hasDraw) {
    if (outcome === 'home') return 'away';
    if (outcome === 'away') return 'home';
  }
  const fixed: Record<string, string> = {
    home: 'X2', X2: 'home', away: '1X', '1X': 'away', draw: '12', '12': 'draw',
    btts_yes: 'btts_no', btts_no: 'btts_yes',
  };
  if (fixed[outcome]) return fixed[outcome];
  const t = parseTotals(outcome);
  if (t) return `${t.dir === 'over' ? 'under' : 'over'}_${t.line}`;
  const sp = parseSpread(outcome);
  if (sp) return `spread_${sp.side === 'home' ? 'away' : 'home'}_${-parseFloat(sp.line)}`;
  return null;
}

/**
 * Przycisk „przeciwnie” do arkusza zakladu. Kurs bierzemy realny, jesli buk go
 * wystawia; `fallbackOdds` (np. z serwera) jest awaryjne. Bez zadnego kursu
 * zwracamy `null` — nie wymyslamy liczb, od ktorych zalezy stawka.
 */
export function counterPick(match: any, outcome: string, fallback?: { odds?: number; prob?: number }): Pick | null {
  const type = mirrorOutcome(outcome, match?.odds?.draw != null);
  if (!type) return null;
  const real = oddsForOutcome(match, type);
  const odds = real?.odds ?? fallback?.odds;
  if (odds == null) return null;
  return {
    type,
    label: outcomeFullLabel(type),
    odds,
    estimated: real?.estimated,
    prob: fallback?.prob,
    bookmakerName: real?.bookmakerName,
    marketLabel: 'Przeciwnie',
    counter: true,
  };
}

// ── Kupony kombo (AKO) ──────────────────────────────────────────────────────

export const isCombo = (b: Bet) => b.kind === 'combo' && !!b.legs?.length;

/** Kurs calego kuponu — iloczyn nog. */
export const comboOdds = (legs: Array<{ odds: number }>) => legs.reduce((a, l) => a * l.odds, 1);

/**
 * Szansa na caly kupon = iloczyn szans nog (zakladamy niezaleznosc zdarzen —
 * dlatego jeden kupon nie powinien miec dwoch typow z tego samego meczu).
 */
export const comboProb = (legs: Array<{ userProb?: number; odds: number }>) =>
  legs.reduce((a, l) => a * (l.userProb ?? 1 / l.odds), 1);

/**
 * Kurs, po ktorym buk faktycznie placi. Na kuponie noga ze zwrotem (push)
 * wypada z mnozenia, wiec wygrany kupon placi mniej niz kurs z momentu zapisu.
 */
export function payoutOdds(bet: Bet): number {
  if (!isCombo(bet)) return bet.odds;
  const live = bet.legs!.filter(l => l.result !== 'void');
  return live.length ? comboOdds(live) : 1;
}

/**
 * Wynik kuponu wprost z nog: jedna przegrana = kupon przegrany, zwroty
 * wypadaja z kuponu, a kupon czeka dopoki czeka jakakolwiek noga.
 */
export function comboResult(legs: BetLeg[]): 'pending' | 'won' | 'lost' | 'void' {
  if (!legs.length) return 'pending';
  if (legs.some(l => l.result === 'lost')) return 'lost';
  if (legs.every(l => l.result === 'void')) return 'void';
  if (legs.every(l => l.result === 'won' || l.result === 'void')) return 'won';
  return 'pending';
}

/** Ligi z kuponu — krotko, zeby zmiescic sie w jednej linijce na liscie. */
export const comboLeaguesLabel = (legs: BetLeg[]) => {
  const names = Array.from(new Set(legs.map(l => leagueName(l.league))));
  return names.length <= 2 ? names.join(' + ') : `${names.length} ligi`;
};

/** Ile pozycji — po polsku, zeby nie bylo „2 pozycji”. */
export const legsWord = (n: number) =>
  n === 1 ? 'pozycja'
    : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? 'pozycje'
      : 'pozycji';

/** Ostatni mecz na kuponie — kupon rozlicza sie dopiero po nim. */
export const comboLastKickoff = (legs: BetLeg[]): string | null => {
  const times = legs.map(l => l.commenceTime).filter(Boolean) as string[];
  if (times.length !== legs.length || !times.length) return null;
  return times.reduce((a, b) => (new Date(b) > new Date(a) ? b : a));
};

export interface Profile {
  nickname: string;
  maxBet: number;
  history: Bet[];
}

export const getBankroll = (profile: Profile | null) => profile?.maxBet || 1000;

export const kellyFraction = (odds: number, prob: number) => {
  const b = odds - 1;
  return b > 0 ? Math.max(0, (b * prob - (1 - prob)) / b) : 0;
};

/** Handicap, np. 'spread_home_-6.5' -> { side: 'home', line: '-6.5' }. */
export function parseSpread(outcome: string) {
  const m = /^spread_(home|away)_(-?\d+(?:\.\d+)?)$/.exec(outcome);
  return m ? { side: m[1] as 'home' | 'away', line: m[2] } : null;
}

/** Linia handicapu zawsze ze znakiem: '-6.5', '+3'. */
const signed = (line: string) => (parseFloat(line) > 0 ? `+${line}` : line);

/** Suma goli, np. 'over_2.5' -> { dir: 'over', line: 2.5 }. */
export function parseTotals(outcome: string) {
  const m = /^(over|under)_(\d+(?:\.\d+)?)$/.exec(outcome);
  return m ? { dir: m[1] as 'over' | 'under', line: m[2] } : null;
}

/** Krotka etykieta typu — do list i historii zakladow. */
export function outcomeLabelOf(o: string): string {
  const fixed: Record<string, string> = {
    home: '1', away: '2', draw: 'X', '1X': '1X', '12': '12', X2: 'X2',
    btts_yes: 'BTTS: Tak', btts_no: 'BTTS: Nie', combo: 'kupon kombo',
  };
  if (fixed[o]) return fixed[o];
  const t = parseTotals(o);
  if (t) return `${t.dir === 'over' ? 'Ponad' : 'Poniżej'} ${t.line}`;
  const sp = parseSpread(o);
  if (sp) return `${sp.side === 'home' ? 'Dom' : 'Goście'} ${signed(sp.line)}`;
  return o;
}

/** Pelna etykieta typu — do arkusza zakladu i modali. */
export function outcomeFullLabel(o: string): string {
  const fixed: Record<string, string> = {
    home: '1 — Dom', away: '2 — Goście', draw: 'X — Remis',
    '1X': '1X — Dom/remis', '12': '12 — Dom/goście', X2: 'X2 — Remis/goście',
    btts_yes: 'Obie strzelą — Tak', btts_no: 'Obie strzelą — Nie',
    combo: 'Kupon kombo (AKO)',
  };
  if (fixed[o]) return fixed[o];
  const t = parseTotals(o);
  if (t) return `${t.dir === 'over' ? 'Ponad' : 'Poniżej'} ${t.line} goli`;
  const sp = parseSpread(o);
  if (sp) return `Handicap: ${sp.side === 'home' ? 'dom' : 'goście'} ${signed(sp.line)}`;
  return o;
}

export function outcomeIcon(t: string): string {
  const fixed: Record<string, string> = {
    home: '🏠', away: '✈️', draw: '🤝',
    '1X': '🛡️', '12': '🛡️', X2: '🛡️',
    btts_yes: '⚽', btts_no: '🚫', combo: '🎟️',
  };
  if (fixed[t]) return fixed[t];
  const tot = parseTotals(t);
  if (tot) return tot.dir === 'over' ? '📈' : '📉';
  if (parseSpread(t)) return '📏';
  return '🎯';
}

export function relWhen(commenceTime: string) {
  const now = new Date();
  const md = new Date(commenceTime);
  const d0 = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const d1 = new Date(md.getFullYear(), md.getMonth(), md.getDate());
  const days = Math.round((d1.getTime() - d0.getTime()) / 86400000);
  const when = days <= 0 ? 'dziś' : days === 1 ? 'jutro' : `za ${days} dni`;
  return { when, far: days >= 7 };
}

/** Druzyny zakladu albo pojedynczej nogi kuponu — z pol, a jak nie ma, z nazwy meczu. */
export function betHomeAway(bet: { home?: string; away?: string; match?: string }) {
  if (bet.home && bet.away) return { home: bet.home, away: bet.away };
  const parts = (bet.match || '').split(' vs ');
  return { home: parts[0] || '', away: parts[1] || '' };
}

/** Zysk (albo strata) z rozstrzygnietego zakladu — kupon placi wg kursu po zwrotach. */
export const betProfit = (b: Bet) =>
  b.result === 'won' ? b.betAmt * (payoutOdds(b) - 1) : b.result === 'lost' ? -b.betAmt : 0;

export function computeStats(history: Bet[]) {
  const placed = history.filter(b => b.betAmt > 0);
  const settled = placed.filter(b => b.result === 'won' || b.result === 'lost');
  // Zwroty stawki (push) sa rozstrzygniete, ale nie licza sie do bilansu
  // ani do win rate — kasa wraca, wiec nie zawyzaja/zanizaja ROI.
  const voided = placed.filter(b => b.result === 'void');
  const wins = settled.filter(b => b.result === 'won');
  const staked = settled.reduce((s, b) => s + b.betAmt, 0);
  // Kupon kombo liczy sie jak jeden zaklad — jedna stawka, jeden wynik, kurs
  // bedacy iloczynem nog. Bez tego ROI i win rate klamaly.
  const profit = settled.reduce((s, b) => s + betProfit(b), 0);
  const combos = placed.filter(isCombo);
  return {
    placedCount: placed.length,
    settledCount: settled.length,
    winsCount: wins.length,
    voidCount: voided.length,
    pendingCount: placed.length - settled.length - voided.length,
    comboCount: combos.length,
    singleCount: placed.length - combos.length,
    winRate: settled.length ? (wins.length / settled.length) * 100 : 0,
    staked,
    profit,
    roi: staked > 0 ? (profit / staked) * 100 : 0,
  };
}

export const leagueName = (key: string) => leagueByKey(key)?.label || key;

export const fmtDateTime = (iso: string, opts: Intl.DateTimeFormatOptions) =>
  new Date(iso).toLocaleString('pl-PL', opts);
