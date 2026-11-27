import { useEffect, useState, useCallback } from 'react';
import { useApp } from '../store';
import { Header } from '../components/Header';
import { fetchRecommended, fetchOdds } from '../api';
import { build1x2Picks, getBankroll, relWhen, outcomeIcon, outcomeFullLabel, outcomeLabelOf, oddsForOutcome, parseSpread, fmtDateTime, Pick } from '../helpers';

function RecCard({ bet, onClick, onInfo, onCoupon, inCoupon, bankroll }: any) {
  const time = fmtDateTime(bet.commenceTime, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  const { when, far } = relWhen(bet.commenceTime);
  const kellyPct = (bet.fractionalKelly * 100).toFixed(1);
  const barWidth = Math.min(100, bet.fractionalKelly * 400).toFixed(0);
  const sourceLabel = bet.probabilitySource === 'model' ? 'wg modelu ELO' : `wg rynku (${bet.bookmakerCount} buki)`;
  const betAmt = Math.round(bankroll * bet.fractionalKelly);
  const rankClass = bet.rank === 1 ? 'top1' : bet.rank === 2 ? 'top2' : bet.rank === 3 ? 'top3' : '';

  return (
    <div className="rec-card" onClick={onClick}>
      <div className="rec-card-top">
        <div className={`rec-rank ${rankClass}`}>{bet.rank}</div>
        <div className="rec-league-badge">{bet.countryFlag} {bet.sportIcon} {bet.sportLabel}</div>
        <div className={`rec-source-badge ${bet.probabilitySource}`}>{sourceLabel}</div>
      </div>
      <div className="rec-match">{bet.homeTeam} vs {bet.awayTeam}</div>
      <div className="rec-time">{time} · <span className={`rec-when${far ? ' far' : ''}`}>{when}</span></div>
      <div className="rec-pick">{outcomeIcon(bet.outcomeType)} Typuj: <strong>{bet.outcomeLabel}</strong></div>
      {bet.estimatedOdds && <div className="rec-dc-note">🛡️ Double chance — kurs szacowany z 1X2 (konserwatywnie). Sprawdź realny kurs „double chance" u buka.</div>}
      <div className="rec-stats">
        <div className="rec-stat"><div className="rec-stat-lbl">Kurs{bet.estimatedOdds ? ' (szac.)' : ''}</div><div className="rec-stat-val">{bet.estimatedOdds ? '~' : ''}{bet.odds.toFixed(2)}</div></div>
        <div className="rec-stat"><div className="rec-stat-lbl">Szansa wg buka</div><div className="rec-stat-val">{(bet.impliedProbability * 100).toFixed(0)}%</div></div>
        <div className="rec-stat"><div className="rec-stat-lbl">Szansa wg modelu</div><div className="rec-stat-val positive">{(bet.ourProbability * 100).toFixed(0)}%</div></div>
        <div className="rec-stat"><div className="rec-stat-lbl">Edge</div><div className="rec-stat-val positive">+{bet.edgePercent.toFixed(1)}%</div></div>
      </div>
      <div className="rec-stake-wrap">
        <div className="rec-stake-lbl">Proponowany zakład</div>
        <div className="rec-stake-amt">💰 {betAmt > 0 ? betAmt + ' PLN' : '< 1 PLN'}</div>
        <div className="rec-stake-sub" onClick={(e) => { e.stopPropagation(); onInfo(betAmt, kellyPct); }}>
          ~{kellyPct}% Twojego bankrolla <span className="rec-info-badge">i</span>
        </div>
        <div className="rec-kelly-bar"><div className="rec-kelly-fill" style={{ width: `${barWidth}%` }} /></div>
      </div>
      <div className="rec-actions">
        <div className="rec-cta">📝 Postaw lub zmień typ →</div>
        <button className={`rec-coupon-btn${inCoupon ? ' on' : ''}`}
          onClick={e => { e.stopPropagation(); onCoupon(); }}>
          {inCoupon ? '✓ na kuponie' : '🎟️ + kupon'}
        </button>
      </div>
    </div>
  );
}

export function Recommended() {
  const { profile, navigate, openSheet, showToast, showKellyInfo, coupon, addToCoupon } = useApp();
  const [bets, setBets] = useState<any[] | null>(null);
  const [loading, setLoading] = useState(true);
  const bankroll = getBankroll(profile);
  // Ten sam mecz + ten sam typ = pozycja juz jest na kuponie.
  const onTicket = new Set(coupon.map(l => `${l.matchId}|${l.outcome}`));

  const load = useCallback(async () => {
    setLoading(true);
    try { setBets(await fetchRecommended()); } catch { setBets(null); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { load(); }, [load]);

  const openBet = async (bet: any) => {
    try {
      const data = await fetchOdds(bet.leagueKey);
      const match = (data.data || []).find((m: any) => m.id === bet.matchId);
      if (!match || !match.odds) { showToast('Nie udało się wczytać kursów meczu'); return; }
      const sheetMatch = { ...match, league: bet.leagueKey };

      // Handicap (NFL): pokazujemy go jako osobny przycisk obok 1X2, zeby dalo
      // sie porownac z moneyline bez zamykania arkusza.
      const sp = parseSpread(bet.outcomeType);
      if (sp) {
        const fresh = (match.spreads || []).find((x: any) => x.side === sp.side && String(x.point) === sp.line);
        // Kurs z rekomendacji moze byc sprzed kilku godzin — bierzemy swiezy,
        // jesli buk nadal wystawia te linie.
        const spreadPick: Pick = {
          type: bet.outcomeType,
          label: outcomeFullLabel(bet.outcomeType),
          odds: fresh?.odds ?? bet.odds,
          prob: bet.ourProbability,
          marketLabel: 'Handicap',
          bookmakerName: fresh?.bookmaker ?? bet.bookmakerName,
        };
        openSheet({
          match: sheetMatch,
          picks: [spreadPick, ...build1x2Picks(match)],
          picksLabel: '1 — Handicap z modelu albo zwykły wynik',
          preselect: { type: bet.outcomeType, odds: spreadPick.odds, prob: bet.ourProbability },
        });
        return;
      }

      const o = oddsForOutcome(match, bet.outcomeType);
      if (!o) { showToast('Nie udało się wczytać kursu tego typu'); return; }
      openSheet({ match: sheetMatch, preselect: { type: bet.outcomeType, odds: o.odds, prob: bet.ourProbability } });
    } catch { showToast('Błąd połączenia z serwerem'); }
  };

  /**
   * Prosto na kupon, bez arkusza — tego chce sie przy skladaniu AKO z polecanych.
   * Kurs bierzemy ten z rekomendacji; na kuponie mozna go poprawic na kurs buka.
   */
  const addRecToCoupon = (bet: any) => {
    addToCoupon({
      matchId: bet.matchId,
      league: bet.leagueKey,
      match: `${bet.homeTeam} vs ${bet.awayTeam}`,
      home: bet.homeTeam,
      away: bet.awayTeam,
      commenceTime: bet.commenceTime,
      outcome: bet.outcomeType,
      label: outcomeLabelOf(bet.outcomeType),
      odds: bet.odds,
      userProb: bet.ourProbability,
      result: 'pending',
    });
    if (bet.estimatedOdds) showToast('Kurs double chance jest szacowany — popraw go na kuponie');
  };

  const onInfo = (betAmt: number, kellyPct: string) => showKellyInfo({ betAmt, kellyPct, bankroll });

  return (
    <>
      <Header title="🎯 Polecane" sub="Top 10 zakładów wg Kelly Criterion" onBack={() => navigate('menu')}
        action={<button className="header-action-btn" disabled={loading} onClick={load}>↻</button>} />
      <div className="recommended-body">
        {loading ? <div className="state-box"><div className="spinner" /><p>Ładowanie...</p></div>
          : !bets || !bets.length
            ? <div className="rec-empty"><div style={{ fontSize: 40, marginBottom: 12 }}>📭</div><p>Brak polecanych zakładów.<br />Załaduj kursy lig i wróć tu później.</p></div>
            : <>
              <div className="rec-combo-hint">
                🎟️ Chcesz kupon kombo (AKO)? Dodaj kilka typów przyciskiem <strong>+ kupon</strong>,
                a potem otwórz kupon z paska na dole i zapisz go jako jeden zakład.
              </div>
              {bets.map(bet => (
                <RecCard key={bet.matchId + bet.outcomeType} bet={bet} bankroll={bankroll}
                  onClick={() => openBet(bet)} onInfo={onInfo}
                  onCoupon={() => addRecToCoupon(bet)}
                  inCoupon={onTicket.has(`${bet.matchId}|${bet.outcomeType}`)} />
              ))}
            </>}
      </div>
    </>
  );
}
