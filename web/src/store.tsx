import React, { createContext, useContext, useState, useCallback, useRef } from 'react';
import { Bet, BetLeg, CouponLeg, Pick, Profile, betHomeAway, comboResult, isCombo } from './helpers';
import { postSettle } from './api';

export type ScreenName =
  | 'disclaimer' | 'profile-setup' | 'menu' | 'bets' | 'power'
  | 'leagues' | 'matches' | 'match-detail' | 'recommended' | 'profile-edit' | 'backtest';

interface Screen { name: ScreenName; params?: any; }

export interface SheetState {
  match: any;
  /** Typy do wyboru. Bez tego arkusz sam zbuduje 1X2 (+ podwojna szansa) z kursow meczu. */
  picks?: Pick[];
  /** Naglowek sekcji wyboru — domyslnie tekst kalkulatora 1X2. */
  picksLabel?: string;
  preselect?: { type: string; odds: number; prob: number };
}

interface AppState {
  profile: Profile | null;
  saveProfile: (p: Profile) => void;
  updateHistory: (fn: (h: Bet[]) => Bet[]) => void;
  screen: Screen;
  navigate: (name: ScreenName, params?: any) => void;
  toast: string | null;
  showToast: (msg: string) => void;
  settlePending: () => Promise<void>;
  // UI: bottom sheet + modale
  sheet: SheetState | null;
  openSheet: (s: SheetState) => void;
  closeSheet: () => void;
  betDetailId: string | null;
  openBetDetail: (id: string) => void;
  closeBetDetail: () => void;
  helpOpen: boolean;
  setHelpOpen: (v: boolean) => void;
  kellyInfo: { betAmt: number; kellyPct: string; bankroll: number } | null;
  showKellyInfo: (info: { betAmt: number; kellyPct: string; bankroll: number } | null) => void;
  // Kupon kombo budowany miedzy ekranami (zyje tez po odswiezeniu apki)
  coupon: CouponLeg[];
  addToCoupon: (leg: CouponLeg) => void;
  updateCouponLeg: (matchId: string, patch: Partial<CouponLeg>) => void;
  removeFromCoupon: (matchId: string) => void;
  clearCoupon: () => void;
  couponOpen: boolean;
  setCouponOpen: (v: boolean) => void;
}

/** Buki tez maja limity pozycji na kuponie — trzymamy sensowna gorna granice. */
export const MAX_COUPON_LEGS = 12;

const Ctx = createContext<AppState>(null as any);
export const useApp = () => useContext(Ctx);

function loadProfile(): Profile | null {
  try {
    const p = JSON.parse(localStorage.getItem('profile') || 'null');
    if (p?.history?.length) {
      for (const b of p.history) {
        if (!b.id) b.id = `${new Date(b.date).getTime() || Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        if (!b.result) b.result = 'pending';
      }
    }
    return p;
  } catch {
    return null;
  }
}

function loadCoupon(): CouponLeg[] {
  try {
    const c = JSON.parse(localStorage.getItem('coupon') || '[]');
    return Array.isArray(c) ? c : [];
  } catch {
    return [];
  }
}

export function AppProvider({ children }: { children: React.ReactNode }) {
  const [profile, setProfile] = useState<Profile | null>(loadProfile);
  const agreed = !!localStorage.getItem('agreedDisclaimer');
  const initial: ScreenName = !agreed ? 'disclaimer' : profile?.nickname ? 'menu' : 'profile-setup';
  const [screen, setScreen] = useState<Screen>({ name: initial });
  const [toast, setToast] = useState<string | null>(null);
  const toastTimer = useRef<any>(null);
  const [sheet, setSheet] = useState<SheetState | null>(null);
  const [betDetailId, setBetDetailId] = useState<string | null>(null);
  const [helpOpen, setHelpOpen] = useState(false);
  const [kellyInfo, showKellyInfo] = useState<{ betAmt: number; kellyPct: string; bankroll: number } | null>(null);
  const [coupon, setCoupon] = useState<CouponLeg[]>(loadCoupon);
  const [couponOpen, setCouponOpen] = useState(false);

  // Zawsze aktualny profil dla callbackow, ktore nie chca sie re-tworzyc.
  const profileRef = useRef<Profile | null>(profile);
  profileRef.current = profile;
  const couponRef = useRef<CouponLeg[]>(coupon);
  couponRef.current = coupon;

  const persist = useCallback((p: Profile | null) => {
    if (p) localStorage.setItem('profile', JSON.stringify(p));
  }, []);

  const saveProfile = useCallback((p: Profile) => {
    setProfile(p);
    persist(p);
  }, [persist]);

  const updateHistory = useCallback((fn: (h: Bet[]) => Bet[]) => {
    setProfile(prev => {
      if (!prev) return prev;
      const next = { ...prev, history: fn(prev.history || []) };
      persist(next);
      return next;
    });
  }, [persist]);

  const navigate = useCallback((name: ScreenName, params?: any) => setScreen({ name, params }), []);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 3500);
  }, []);

  const persistCoupon = useCallback((legs: CouponLeg[]) => {
    setCoupon(legs);
    localStorage.setItem('coupon', JSON.stringify(legs));
  }, []);

  /**
   * Dodaje typ na kupon. Jeden mecz = jedna pozycja: buk nie przyjmie dwoch
   * typow z tego samego spotkania, a i nasza matma (iloczyn szans) zalozyla,
   * ze zdarzenia sa niezalezne. Powtorzony mecz podmienia wiec typ.
   */
  const addToCoupon = useCallback((leg: CouponLeg) => {
    const current = couponRef.current;
    const idx = current.findIndex(l => l.matchId === leg.matchId);
    if (idx === -1 && current.length >= MAX_COUPON_LEGS) {
      showToast(`Kupon ma już ${MAX_COUPON_LEGS} pozycji — więcej nie wejdzie`);
      return;
    }
    const next = idx === -1 ? [...current, leg] : current.map((l, i) => (i === idx ? leg : l));
    persistCoupon(next);
    showToast(idx === -1 ? `Na kuponie: ${next.length} ${next.length === 1 ? 'pozycja' : 'pozycje'}` : 'Podmieniono typ na tym meczu');
  }, [persistCoupon, showToast]);

  /** Korekta pozycji — glownie kurs, bo u buka bywa inny niz w naszych danych. */
  const updateCouponLeg = useCallback((matchId: string, patch: Partial<CouponLeg>) => {
    persistCoupon(couponRef.current.map(l => (l.matchId === matchId ? { ...l, ...patch } : l)));
  }, [persistCoupon]);

  const removeFromCoupon = useCallback((matchId: string) => {
    persistCoupon(couponRef.current.filter(l => l.matchId !== matchId));
  }, [persistCoupon]);

  const clearCoupon = useCallback(() => {
    persistCoupon([]);
    setCouponOpen(false);
  }, [persistCoupon]);

  const settlePending = useCallback(async () => {
    const now = Date.now();
    const history: Bet[] = profileRef.current?.history || [];
    const open = (b: Bet) => b.betAmt > 0 && b.result !== 'won' && b.result !== 'lost' && b.result !== 'void';
    const started = (t?: string | null) => !!t && new Date(t).getTime() <= now;

    // Kupon rozliczamy noga po nodze: kazda pozycja idzie na serwer osobno pod
    // kluczem `<id kuponu>::<nr nogi>`, a wynik kuponu wyliczamy z nog.
    const payload: Array<{ id: string; league: string; home: string; away: string; outcome: string; commenceTime?: string | null }> = [];
    for (const b of history) {
      if (!open(b)) continue;
      if (isCombo(b)) {
        b.legs!.forEach((l, i) => {
          if (l.result === 'won' || l.result === 'lost' || l.result === 'void') return;
          if (!started(l.commenceTime)) return;
          const { home, away } = betHomeAway(l);
          if (!home || !away) return;
          payload.push({ id: `${b.id}::${i}`, league: l.league, home, away, outcome: l.outcome, commenceTime: l.commenceTime });
        });
        continue;
      }
      if (!started(b.commenceTime)) continue;
      const { home, away } = betHomeAway(b);
      if (!b.id || !home || !away) continue;
      payload.push({ id: b.id, league: b.league, home, away, outcome: b.outcome, commenceTime: b.commenceTime });
    }
    if (!payload.length) return;
    try {
      const data = await postSettle(payload);
      const map = new Map<string, any>((data.settled || []).map((s: any) => [s.id, s]));
      const done = (r?: string) => r === 'won' || r === 'lost' || r === 'void';
      updateHistory(h => h.map(b => {
        if (isCombo(b)) {
          let changed = false;
          const legs: BetLeg[] = b.legs!.map((l, i) => {
            const s = map.get(`${b.id}::${i}`);
            if (!s || !done(s.result)) return l;
            changed = true;
            return { ...l, result: s.result, homeScore: s.homeScore, awayScore: s.awayScore };
          });
          return changed ? { ...b, legs, result: comboResult(legs) } : b;
        }
        const s = map.get(b.id);
        if (s && done(s.result)) {
          return { ...b, result: s.result, homeScore: s.homeScore, awayScore: s.awayScore };
        }
        return b;
      }));
    } catch { /* offline */ }
  }, [updateHistory]);

  return (
    <Ctx.Provider value={{
      profile, saveProfile, updateHistory, screen, navigate, toast, showToast, settlePending,
      sheet, openSheet: setSheet, closeSheet: () => setSheet(null),
      betDetailId, openBetDetail: setBetDetailId, closeBetDetail: () => setBetDetailId(null),
      helpOpen, setHelpOpen,
      kellyInfo, showKellyInfo,
      coupon, addToCoupon, updateCouponLeg, removeFromCoupon, clearCoupon, couponOpen, setCouponOpen,
    }}>
      {children}
    </Ctx.Provider>
  );
}
