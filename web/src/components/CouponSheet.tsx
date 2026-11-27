import { useEffect, useState } from 'react';
import { useApp } from '../store';
import {
  comboLeaguesLabel, comboLastKickoff, comboOdds, comboProb, fmtDateTime, getBankroll,
  kellyFraction, legsWord, outcomeIcon, outcomeLabelOf,
} from '../helpers';

/**
 * Kupon kombo (AKO) — kilka typów na jednym kuponie, jedna stawka.
 *
 * Kurs to iloczyn nóg, a szansa — iloczyn szans, więc wraz z każdą pozycją
 * marża buka mnoży się razem z kursem. Pokazujemy to wprost, bo kombo prawie
 * zawsze ma gorszą wartość oczekiwaną niż te same typy postawione pojedynczo.
 */
export function CouponSheet() {
  const { coupon, removeFromCoupon, updateCouponLeg, clearCoupon, setCouponOpen, profile, updateHistory, showToast } = useApp();
  const bankroll = getBankroll(profile);
  const [open, setOpen] = useState(false);
  const [stakeStr, setStakeStr] = useState('');
  const [stakeEdited, setStakeEdited] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  // Kurs nogi w trakcie wpisywania — do store'u wchodzi tylko wartosc sensowna.
  const [oddsDraft, setOddsDraft] = useState<Record<string, string>>({});

  const editOdds = (matchId: string, raw: string) => {
    setOddsDraft(d => ({ ...d, [matchId]: raw }));
    const v = parseFloat(raw.replace(',', '.'));
    if (Number.isFinite(v) && v > 1.01) updateCouponLeg(matchId, { odds: v });
  };
  const commitOdds = (matchId: string) => setOddsDraft(({ [matchId]: _drop, ...rest }) => rest);

  useEffect(() => { requestAnimationFrame(() => setOpen(true)); }, []);

  const close = () => { setOpen(false); setTimeout(() => setCouponOpen(false), 300); };

  const odds = comboOdds(coupon);
  const prob = comboProb(coupon);
  const implied = odds > 0 ? 1 / odds : 0;
  const kelly = kellyFraction(odds, prob);
  const hasValue = prob > implied && kelly > 0;
  // Kelly przy wysokim kursie proponuje grosze — kombo zwykle stawia sie male
  // kwoty, wiec gdy nie ma value, startujemy od 2 PLN i user poprawia.
  const suggested = Math.max(hasValue ? Math.round(bankroll * kelly / 4) : 0, 0);
  const defaultStake = suggested > 0 ? suggested : 2;
  const typed = parseFloat(stakeStr.replace(',', '.'));
  const stake = stakeEdited && Number.isFinite(typed) && typed >= 0 ? Math.round(typed) : defaultStake;
  const payout = Math.round(stake * odds);

  const save = () => {
    if (coupon.length < 2) { showToast('Kupon kombo potrzebuje co najmniej 2 pozycji'); return; }
    const legs = coupon.map(l => ({ ...l, result: 'pending' as const }));
    const leagues = new Set(legs.map(l => l.league));
    const bet = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      date: new Date().toISOString(),
      // Kupon rozlicza sie po ostatnim meczu — wczesniej nie ma czego sprawdzac.
      commenceTime: comboLastKickoff(legs),
      league: leagues.size === 1 ? legs[0].league : 'combo',
      match: `Kupon kombo · ${legs.length} ${legsWord(legs.length)}`,
      outcome: 'combo',
      odds,
      userProb: prob,
      betAmt: stake,
      hasValue,
      kind: 'combo' as const,
      legs,
      result: 'pending' as const,
    };
    updateHistory(h => [bet, ...h].slice(0, 50));
    clearCoupon();
    showToast(`Zapisano kupon: ${legs.length} ${legsWord(legs.length)} · ${stake} PLN`);
    setOpen(false);
  };

  return (
    <>
      <div id="overlay" style={{ display: 'block' }} onClick={close} />
      <div id="coupon-sheet" className={open ? 'open' : ''}>
        <div className="sheet-handle" />
        <div className="sheet-header">
          <span className="sheet-close" onClick={close}>✕</span>
          <div className="sheet-match-time">🎟️ Kupon kombo — wszystkie pozycje muszą wejść</div>
          <div className="sheet-match-title">
            {coupon.length} {legsWord(coupon.length)}{coupon.length ? ` · ${comboLeaguesLabel(coupon)}` : ''}
          </div>
        </div>

        <div className="sheet-section">
          <div className="sheet-section-label">1 — Pozycje na kuponie</div>
          {!coupon.length
            ? <div className="coupon-empty">
              Kupon jest pusty. Wejdź w <strong>Polecane</strong> i dodaj typy przyciskiem
              <strong> + kupon</strong>, albo wybierz typ w arkuszu zakładu i kliknij
              <strong> „Dodaj do kuponu kombo”</strong>.
            </div>
            : coupon.map(l => (
              <div key={l.matchId} className="coupon-leg">
                <div className="coupon-leg-main">
                  <div className="coupon-leg-match">{l.match}</div>
                  <div className="coupon-leg-meta">
                    {l.commenceTime ? fmtDateTime(l.commenceTime, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : 'termin nieznany'}
                  </div>
                  <div className="coupon-leg-pick">
                    {outcomeIcon(l.outcome)} {l.label || outcomeLabelOf(l.outcome)}
                    {l.userProb != null && <span className="coupon-leg-prob"> · model {Math.round(l.userProb * 100)}%</span>}
                  </div>
                </div>
                <div className="coupon-leg-odds">
                  <input type="number" step="0.01" min="1.02" inputMode="decimal"
                    value={oddsDraft[l.matchId] ?? l.odds.toFixed(2)}
                    onChange={e => editOdds(l.matchId, e.target.value)}
                    onBlur={() => commitOdds(l.matchId)} />
                  <div className="coupon-leg-odds-lbl">kurs</div>
                </div>
                <button className="coupon-leg-del" title="Usuń z kuponu" onClick={() => removeFromCoupon(l.matchId)}>✕</button>
              </div>
            ))}
        </div>

        {coupon.length > 0 && (
          <div className="sheet-section">
            <div className="sheet-section-label">2 — Kurs, szansa i stawka</div>

            <div className="coupon-sum">
              <div className="coupon-sum-cell">
                <div className="coupon-sum-lbl">Kurs łączny</div>
                <div className="coupon-sum-val">{odds.toFixed(2)}</div>
              </div>
              <div className="coupon-sum-cell">
                <div className="coupon-sum-lbl">Szansa wg modelu</div>
                <div className="coupon-sum-val">{(prob * 100).toFixed(1)}%</div>
              </div>
              <div className="coupon-sum-cell">
                <div className="coupon-sum-lbl">Szansa wg buka</div>
                <div className="coupon-sum-val">{(implied * 100).toFixed(1)}%</div>
              </div>
            </div>

            <div className={`verdict ${hasValue ? 'value' : 'no-value'}`}>
              <div className="verdict-icon">{hasValue ? '✅' : '⚠️'}</div>
              <div className="verdict-title">{hasValue ? 'KUPON MA VALUE' : 'KUPON BEZ VALUE'}</div>
              <div className="verdict-amount">{hasValue ? (suggested > 0 ? `${suggested} PLN` : '< 1 PLN') : 'Kelly: 0 PLN'}</div>
              <div className="verdict-sub">{hasValue ? `Kelly ¼ z bankrolla ${bankroll.toLocaleString('pl-PL')} PLN` : 'Kelly nie poleca tego kuponu'}</div>
              <div className="verdict-explain">
                {coupon.length} {legsWord(coupon.length)} musi wejść naraz — szanse się mnożą, a razem z nimi
                marża buka. {hasValue
                  ? 'Model wciąż widzi przewagę, ale te same typy pojedynczo zwykle dają lepszy wynik długoterminowo.'
                  : 'Model wycenia ten kupon niżej niż bukmacher. Jak chcesz go zagrać dla zabawy — wpisz swoją stawkę poniżej i zapisz, statystyki to policzą uczciwie.'}
              </div>
            </div>

            <div className="stake-edit">
              <div className="stake-edit-row">
                <label className="stake-edit-lbl">Stawka za kupon</label>
                <input className="stake-edit-input" type="number" min="0" step="1" inputMode="numeric"
                  value={stakeEdited ? stakeStr : String(defaultStake)}
                  onChange={e => { setStakeEdited(true); setStakeStr(e.target.value); }} />
                <span className="stake-edit-cur">PLN</span>
              </div>
              <div className="stake-edit-note">
                Przy {stake} PLN i kursie {odds.toFixed(2)} kupon płaci <strong>{payout} PLN</strong>
                {' '}(zysk +{Math.max(0, payout - stake)} PLN).
              </div>
            </div>

            <button className="save-bet-btn" disabled={coupon.length < 2} onClick={save}>
              💾 Zapisz jako kupon kombo
            </button>
            {coupon.length < 2 && <div className="coupon-hint">Dodaj jeszcze jedną pozycję — kupon kombo to minimum 2 typy.</div>}

            {!confirmClear
              ? <button className="coupon-clear-btn" onClick={() => setConfirmClear(true)}>🗑️ Wyczyść kupon</button>
              : <div className="coupon-confirm">
                <div className="coupon-confirm-txt">Usunąć wszystkie pozycje z kuponu?</div>
                <div className="coupon-confirm-row">
                  <button className="coupon-confirm-yes" onClick={() => { clearCoupon(); showToast('Kupon wyczyszczony'); }}>Tak, wyczyść</button>
                  <button className="coupon-confirm-no" onClick={() => setConfirmClear(false)}>Anuluj</button>
                </div>
              </div>}
          </div>
        )}
      </div>
    </>
  );
}
