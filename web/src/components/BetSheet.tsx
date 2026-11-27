import { useEffect, useMemo, useState } from 'react';
import { useApp } from '../store';
import { fetchPredict } from '../api';
import {
  build1x2Picks, counterPick, getBankroll, kellyFraction, outcomeFullLabel, outcomeLabelOf, Pick,
} from '../helpers';

const clampProb = (p: number) => Math.min(0.99, Math.max(0.01, p));

export function BetSheet() {
  const { sheet, closeSheet, profile, updateHistory, showToast, addToCoupon, setCouponOpen } = useApp();
  const match = sheet!.match;
  const preselect = sheet!.preselect;
  const bankroll = getBankroll(profile);
  // Typy podane z zewnatrz (np. analiza meczu) maja pierwszenstwo nad 1X2 z kursow.
  const outcomes = sheet!.picks?.length ? sheet!.picks : build1x2Picks(match);
  const picksLabel = sheet!.picksLabel || '1 — Wybierz wynik który chcesz obstawić';

  const [selected, setSelected] = useState<Pick | null>(null);
  const [userProb, setUserProb] = useState(0.5);
  const [nflProb, setNflProb] = useState<number | null>(null);
  const [open, setOpen] = useState(false);
  // Kurs i stawka do recznej korekty — buk ma swoje liczby, a Kelly to tylko
  // podpowiedz. Bez tego historia rozjezdza sie z tym, co faktycznie wplacone.
  const [oddsStr, setOddsStr] = useState('');
  const [stakeStr, setStakeStr] = useState('');
  const [stakeEdited, setStakeEdited] = useState(false);

  useEffect(() => { requestAnimationFrame(() => setOpen(true)); }, []);

  // NFL: prefetch predykcji modelu
  useEffect(() => {
    if (match.league === 'nfl') {
      fetchPredict(match.homeTeam, match.awayTeam)
        .then(d => { if (d?.homeWinProbability != null) setNflProb(d.homeWinProbability); })
        .catch(() => {});
    }
  }, [match]);

  /**
   * Typy przeciwne — „model mowi Dallas -3.5, ale ja w to nie wierze”.
   * Dla handicapu to ta sama linia z drugiej strony, nie zwykla wygrana rywala.
   * Kurs bierzemy tylko realny (z kursow meczu albo podany z serwera) —
   * czego nie wiemy, tego nie pokazujemy.
   */
  const counters = useMemo<Pick[]>(() => {
    const list = outcomes.filter(o => o.counter);
    const seen = new Set(outcomes.map(o => o.type));
    for (const o of outcomes) {
      if (o.counter) continue;
      const c = counterPick(match, o.type, { prob: o.prob != null ? 1 - o.prob : undefined });
      if (c && !seen.has(c.type)) { seen.add(c.type); list.push(c); }
    }
    return list;
  }, [outcomes, match]);

  const picks = useMemo(() => outcomes.filter(o => !o.counter), [outcomes]);

  const select = (oc: Pick) => {
    setSelected(oc);
    setOddsStr(oc.odds.toFixed(2));
    setStakeEdited(false);
    const implied = 1 / oc.odds;
    // Prob z modelu (analiza meczu) > predykcja NFL > wycena buka.
    let def = oc.prob ?? implied;
    if (oc.prob == null && match.league === 'nfl' && nflProb != null) {
      def = oc.type === 'home' ? nflProb : oc.type === 'away' ? 1 - nflProb : implied;
    }
    setUserProb(clampProb(def));
  };

  // Preselect z rekomendacji / analizy meczu
  useEffect(() => {
    if (!preselect) return;
    const oc = outcomes.find(o => o.type === preselect.type)
      || { type: preselect.type, label: outcomeFullLabel(preselect.type), odds: preselect.odds };
    setSelected(oc);
    setOddsStr(oc.odds.toFixed(2));
    setUserProb(clampProb(preselect.prob));
  }, []);

  const close = () => { setOpen(false); setTimeout(closeSheet, 300); };

  // Kurs z inputa, dopoki jest sensowny — inaczej trzymamy sie kursu z przycisku.
  const typedOdds = parseFloat(oddsStr.replace(',', '.'));
  const odds = selected ? (Number.isFinite(typedOdds) && typedOdds > 1.01 ? typedOdds : selected.odds) : 0;

  const implied = odds ? 1 / odds : 0;
  const kelly = selected ? kellyFraction(odds, userProb) : 0;
  const suggested = Math.round(bankroll * kelly / 4);
  const hasValue = selected ? userProb > implied && kelly > 0 : false;
  const typedStake = parseFloat(stakeStr.replace(',', '.'));
  const stake = stakeEdited && Number.isFinite(typedStake) && typedStake >= 0 ? Math.round(typedStake) : suggested;
  const profit = Math.round(stake * (odds - 1));

  const leg = () => ({
    matchId: String(match.id || `${match.homeTeam}|${match.awayTeam}|${match.commenceTime}`),
    league: match.league,
    match: `${match.homeTeam} vs ${match.awayTeam}`,
    home: match.homeTeam,
    away: match.awayTeam,
    commenceTime: match.commenceTime || null,
    outcome: selected!.type,
    label: outcomeLabelOf(selected!.type),
    odds,
    userProb,
    result: 'pending' as const,
  });

  const save = () => {
    if (!selected) return;
    const bet = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      date: new Date().toISOString(),
      commenceTime: match.commenceTime || null,
      league: match.league,
      match: `${match.homeTeam} vs ${match.awayTeam}`,
      home: match.homeTeam,
      away: match.awayTeam,
      outcome: selected.type,
      odds,
      userProb,
      betAmt: stake,
      hasValue,
      kind: 'single' as const,
      result: 'pending' as const,
    };
    updateHistory(h => [bet, ...h].slice(0, 50));
    showToast(stake > 0 ? `Zapisano: ${stake} PLN` : 'Zapisano: PASS (0 PLN)');
    close();
  };

  const addToTicket = () => {
    if (!selected) return;
    addToCoupon(leg());
    // Kupon pokazujemy dopiero, gdy arkusz zjedzie — inaczej mignelyby oba.
    setOpen(false);
    setTimeout(() => { closeSheet(); setCouponOpen(true); }, 300);
  };

  const time = new Date(match.commenceTime).toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' });
  const date = new Date(match.commenceTime).toLocaleDateString('pl-PL', { weekday: 'long', day: 'numeric', month: 'long' });
  const modelSource = selected?.counter
    ? 'przeciwnie do modelu'
    : selected?.prob != null
      ? 'wg modelu'
      : match.league === 'nfl' && nflProb != null && selected && selected.type !== 'draw'
        ? 'wg modelu ELO'
        : 'możesz zmienić ↑';

  const outcomeBtn = (oc: Pick) => (
    <div key={oc.type}
      className={`outcome-btn${oc.estimated ? ' est' : ''}${oc.counter ? ' counter' : ''}${selected?.type === oc.type ? ' selected' : ''}`}
      onClick={() => select(oc)}>
      {oc.marketLabel && <div className="outcome-btn-market">{oc.marketLabel}</div>}
      <div className="outcome-btn-label">{oc.label}</div>
      <div className="outcome-btn-odds">{oc.estimated ? '~' : ''}{oc.odds.toFixed(2)}</div>
      <div className="outcome-btn-implied">{oc.estimated ? 'szac. z 1X2' : `${(100 / oc.odds).toFixed(0)}% wg buka`}</div>
    </div>
  );

  return (
    <>
      <div id="overlay" style={{ display: 'block' }} onClick={close} />
      <div id="sheet" className={open ? 'open' : ''}>
        <div className="sheet-handle" />
        <div className="sheet-header">
          <span className="sheet-close" onClick={close}>✕</span>
          <div className="sheet-match-time">{date}, {time}</div>
          <div className="sheet-match-title">{match.homeTeam} vs {match.awayTeam}</div>
        </div>

        <div className="sheet-section">
          <div className="sheet-section-label">{picksLabel}</div>
          <div className="outcome-row">{picks.map(outcomeBtn)}</div>

          {counters.length > 0 && (
            <>
              <div className="sheet-section-label counter-label">
                Nie zgadzasz się? Obstaw przeciwnie
              </div>
              <div className="outcome-row">{counters.map(outcomeBtn)}</div>
              <div className="counter-note">
                Handicap z drugiej strony to ta sama linia odwrócona — np. zamiast „dom -3.5”
                bierzesz „goście +3.5”, a nie samą wygraną gości.
              </div>
            </>
          )}
        </div>

        {selected && (
          <div className="sheet-section">
            <div className="sheet-section-label">2 — Oceń szansę i sprawdź czy warto</div>

            <div className="odds-edit-row">
              <label className="odds-edit-lbl">Kurs u Twojego buka</label>
              <input className="odds-edit-input" type="number" step="0.01" min="1.02" inputMode="decimal"
                value={oddsStr} onChange={e => setOddsStr(e.target.value)} />
              {Math.abs(odds - selected.odds) > 0.004 && (
                <button className="odds-edit-reset" onClick={() => setOddsStr(selected.odds.toFixed(2))}>
                  ↺ {selected.odds.toFixed(2)}
                </button>
              )}
            </div>

            <div className="prob-row">
              <div className="prob-box">
                <div className="prob-box-lbl">Bukmacher wycenia<br />szansę na:</div>
                <div className="prob-box-val">{(implied * 100).toFixed(0)}%</div>
                <div className="prob-box-sub">kurs {odds.toFixed(2)}</div>
              </div>
              <div className="prob-box yours">
                <div className="prob-box-lbl">Twoja ocena<br />szansy:</div>
                <div className="prob-box-val">{Math.round(userProb * 100)}%</div>
                <div className="prob-box-sub">{modelSource}</div>
              </div>
            </div>
            <div className="slider-lbl">Przesuń suwak jeśli uważasz, że rzeczywista szansa jest <strong>wyższa lub niższa</strong>:</div>
            <div className="slider-row">
              <span className="slider-edge">1%</span>
              <input type="range" min={1} max={99} value={Math.round(userProb * 100)} onChange={e => setUserProb(parseInt(e.target.value) / 100)} />
              <span className="slider-edge">99%</span>
            </div>
            <div className={`verdict ${hasValue ? 'value' : 'no-value'}`}>
              <div className="verdict-icon">{hasValue ? '✅' : '❌'}</div>
              <div className="verdict-title">{hasValue ? 'WARTO POSTAWIĆ' : 'NIE STAWIAJ'}</div>
              <div className="verdict-amount">{hasValue ? (suggested > 0 ? `${suggested} PLN` : '< 1 PLN') : 'Brak value'}</div>
              {hasValue && <div className="verdict-sub">Kelly ¼ z bankrolla {bankroll.toLocaleString('pl-PL')} PLN</div>}
              {hasValue && <div><div className="verdict-profit">Możliwy zysk: +{profit} PLN</div></div>}
              <div className="verdict-explain">
                {hasValue
                  ? `Twoja ocena (${Math.round(userProb * 100)}%) jest wyższa niż wycena bukmachera (${Math.round(implied * 100)}%) — statystycznie opłaca się stawiać.`
                  : userProb <= implied
                    ? `Bukmacher wycenia szansę wyżej (${Math.round(implied * 100)}%) niż Ty (${Math.round(userProb * 100)}%). Nie opłaca się.`
                    : 'Różnica między Twoją oceną a kursem jest zbyt mała, żeby stawiać.'}
              </div>
            </div>

            <div className="stake-edit">
              <div className="stake-edit-row">
                <label className="stake-edit-lbl">Stawka, którą wpłacasz</label>
                <input className="stake-edit-input" type="number" min="0" step="1" inputMode="numeric"
                  value={stakeEdited ? stakeStr : String(suggested)}
                  onChange={e => { setStakeEdited(true); setStakeStr(e.target.value); }} />
                <span className="stake-edit-cur">PLN</span>
              </div>
              <div className="stake-edit-note">
                {stakeEdited && stake !== suggested
                  ? `Kelly ¼ proponuje ${suggested} PLN — zapisujemy ${stake} PLN, bo tyle realnie stawiasz.`
                  : 'Zmień, jeśli u buka stawiasz inną kwotę — statystyki liczą się z tej liczby.'}
              </div>
            </div>

            <button className="save-bet-btn" onClick={save}>💾 Zapisz jako pojedynczy</button>
            <button className="combo-add-btn" onClick={addToTicket}>🎟️ Dodaj do kuponu kombo</button>
          </div>
        )}
      </div>
    </>
  );
}
