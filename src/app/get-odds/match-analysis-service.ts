import axios from 'axios';
import * as dotenv from 'dotenv';
import { Sport, SportConfig } from '../utils/enums/sport';
import { SoccerPredictionModel, isSoccerSport } from './soccer-prediction-model';
import { HybridPredictionModel } from './hybrid-prediction-model';
import { coverProbability, expectedHomeMargin, formatLine } from './nfl-spread-model';

dotenv.config();

/** Typ przeciwny do rekomendacji — z realnym kursem buka, jesli go wystawia. */
export interface CounterOutcome {
    outcomeType: string;
    outcomeLabel: string;
    marketLabel: string;
    odds: number;
    bookmakerName: string;
    /** Szansa wg modelu, jesli znamy ja dla tego typu. */
    ourProbability?: number;
}

export interface MatchBetRecommendation {
    rank: number;
    marketKey: string;
    marketLabel: string;
    /** Kanoniczny typ zakladu, zrozumialy dla frontu i /api/settle:
     *  'home'|'draw'|'away'|'1X'|'12'|'X2'|'over_2.5'|'under_2.5'|'btts_yes'|'btts_no' */
    outcomeType: string;
    outcomeLabel: string;
    odds: number;
    bookmakerName: string;
    ourProbability: number;
    impliedProbability: number;
    kellyFraction: number;
    fractionalKelly: number;
    edgePercent: number;
    /**
     * Co obstawic, jesli user nie wierzy w ten typ — np. przy „ponad 2.5”
     * jest to „poniżej 2.5” z realnym kursem. Brak pola = buk nie wystawia
     * przeciwnej strony (albo nie potrafimy jej rozliczyc).
     */
    counter?: CounterOutcome;
}

export interface MatchAnalysis {
    matchId: string;
    homeTeam: string;
    awayTeam: string;
    sport: Sport;
    xgHome?: number;
    xgAway?: number;
    /** NFL: oczekiwany margines gospodarzy w punktach (dodatni = faworyt). */
    expectedMargin?: number;
    recommendations: MatchBetRecommendation[];
    marketsChecked: number;
    computedAt: string;
}

const MIN_EDGE   = 0.02;   // 2% minimum edge
const MIN_KELLY  = 0.005;  // 0.5% Kelly
const MAX_KELLY  = 0.30;   // safety cap before fractioning
const MAX_GOALS  = 9;

export class MatchAnalysisService {
    private readonly apiKey: string;
    private readonly baseUrl = 'https://api.the-odds-api.com/v4';

    constructor(
        private soccerModel: SoccerPredictionModel,
        private predictionModel: HybridPredictionModel
    ) {
        this.apiKey = process.env.apiKey || '';
    }

    public async analyzeMatch(
        eventId: string,
        sport: Sport,
        homeTeam: string,
        awayTeam: string
    ): Promise<MatchAnalysis> {
        const config = SportConfig[sport];

        // Fetch multi-market odds for this specific event
        const markets = isSoccerSport(sport)
            ? 'h2h,totals,btts,double_chance'
            : 'h2h,spreads,totals';

        let bookmakers: any[] = [];
        try {
            const res = await axios.get(`${this.baseUrl}/sports/${sport}/events/${eventId}/odds`, {
                params: { apiKey: this.apiKey, regions: config.region, markets, oddsFormat: 'decimal' }
            });
            bookmakers = res.data?.bookmakers ?? [];
            console.log(`[MatchAnalysis] ${homeTeam} vs ${awayTeam}: ${bookmakers.length} bukmacherów`);
        } catch (err: any) {
            console.error(`[MatchAnalysis] błąd API: ${err?.message}`);
        }

        // Get model probabilities
        let xgHome: number | undefined;
        let xgAway: number | undefined;
        let expectedMargin: number | undefined;
        let modelProbs: Record<string, number> = {};

        if (isSoccerSport(sport)) {
            const pred = await this.soccerModel.predict(homeTeam, awayTeam, sport).catch(() => null);
            if (pred) {
                xgHome = pred.lambdaHome;
                xgAway = pred.lambdaAway;
                modelProbs = this.computeSoccerProbs(pred.lambdaHome, pred.lambdaAway, homeTeam, awayTeam);
                console.log(`[MatchAnalysis] xG: dom=${xgHome.toFixed(2)} goście=${xgAway.toFixed(2)}`);
            }
        } else if (sport === Sport.NFL) {
            const p = await this.predictionModel.getPredictionAsync(homeTeam, awayTeam).catch(() => null);
            if (p != null) {
                modelProbs[`h2h_${homeTeam}`] = p;
                modelProbs[`h2h_${awayTeam}`] = 1 - p;
                // W NFL glownym rynkiem jest handicap, nie moneyline — przeliczamy
                // szanse wygranej na oczekiwany margines i z niego na pokrycie spreadu.
                Object.assign(modelProbs, this.computeNflSpreadProbs(p, bookmakers, homeTeam, awayTeam));
                expectedMargin = expectedHomeMargin(p);
                console.log(`[MatchAnalysis] NFL: P(dom)=${(p * 100).toFixed(0)}% → oczekiwany margines ${expectedMargin.toFixed(1)} pkt`);
            }
        }

        // Scan all bookmakers + markets and find value
        const candidates: Omit<MatchBetRecommendation, 'rank'>[] = [];
        // Najlepszy kurs dla KAZDEGO rozliczalnego typu — takze tego bez value.
        // Z tego bierzemy potem typ przeciwny do rekomendacji.
        const allOutcomes = new Map<string, CounterOutcome>();
        let marketsChecked = 0;

        for (const bm of bookmakers) {
            for (const mkt of bm.markets ?? []) {
                for (const outcome of mkt.outcomes ?? []) {
                    marketsChecked++;
                    if (outcome.price <= 1.01) continue;

                    // Bez kanonicznego typu nie damy rady zapisac ani rozliczyc zakladu.
                    const outcomeType = this.canonicalOutcome(mkt.key, outcome, homeTeam, awayTeam);
                    if (!outcomeType) continue;

                    const modelKey = this.buildModelKey(mkt.key, outcome, homeTeam, awayTeam);
                    const modelProb = modelProbs[modelKey];

                    const known = allOutcomes.get(outcomeType);
                    if (!known || outcome.price > known.odds) {
                        allOutcomes.set(outcomeType, {
                            outcomeType,
                            outcomeLabel: this.outcomeLabel(mkt.key, outcome, homeTeam, awayTeam),
                            marketLabel: this.marketLabel(mkt.key, outcome.point),
                            odds: outcome.price,
                            bookmakerName: bm.title,
                            ourProbability: modelProb ?? undefined,
                        });
                    }

                    if (modelProb == null) continue;

                    const impliedProb = 1 / outcome.price;
                    const edge = modelProb - impliedProb;
                    const b = outcome.price - 1;
                    const kelly = Math.min(MAX_KELLY, (b * modelProb - (1 - modelProb)) / b);

                    if (edge <= MIN_EDGE || kelly <= MIN_KELLY) continue;

                    candidates.push({
                        marketKey:    mkt.key,
                        marketLabel:  this.marketLabel(mkt.key, outcome.point),
                        outcomeType,
                        outcomeLabel: this.outcomeLabel(mkt.key, outcome, homeTeam, awayTeam),
                        odds:         outcome.price,
                        bookmakerName: bm.title,
                        ourProbability:    modelProb,
                        impliedProbability: impliedProb,
                        kellyFraction:   kelly,
                        fractionalKelly: kelly / 4,
                        edgePercent:     edge * 100
                    });
                }
            }
        }

        // Deduplicate: keep best odds per (market + outcome)
        const best = new Map<string, Omit<MatchBetRecommendation, 'rank'>>();
        for (const c of candidates) {
            const key = c.outcomeType;
            const existing = best.get(key);
            if (!existing || c.odds > existing.odds) best.set(key, c);
        }

        const twoWay = !isSoccerSport(sport);
        const top3 = Array.from(best.values())
            .sort((a, b) => b.kellyFraction - a.kellyFraction)
            .slice(0, 3)
            .map((bet, i) => {
                const mirror = this.mirrorOutcome(bet.outcomeType, twoWay);
                const counter = mirror ? allOutcomes.get(mirror) : undefined;
                return { ...bet, rank: i + 1, ...(counter ? { counter } : {}) };
            });

        console.log(`[MatchAnalysis] marketsChecked=${marketsChecked} candidates=${candidates.length} top3=${top3.length}`);

        return { matchId: eventId, homeTeam, awayTeam, sport, xgHome, xgAway, expectedMargin, recommendations: top3, marketsChecked, computedAt: new Date().toISOString() };
    }

    // ── Soccer: full Poisson distribution across all markets ──────────────────

    private computeSoccerProbs(lH: number, lA: number, home: string, away: string): Record<string, number> {
        const probs: Record<string, number> = {};

        // Joint goal matrix
        const joint: number[][] = Array.from({ length: MAX_GOALS + 1 }, (_, h) =>
            Array.from({ length: MAX_GOALS + 1 }, (_, a) => poissonPMF(h, lH) * poissonPMF(a, lA))
        );

        // 1X2
        let hw = 0, dr = 0, aw = 0;
        for (let h = 0; h <= MAX_GOALS; h++) {
            for (let a = 0; a <= MAX_GOALS; a++) {
                if (h > a) hw += joint[h][a];
                else if (h === a) dr += joint[h][a];
                else aw += joint[h][a];
            }
        }
        const total = hw + dr + aw;
        probs[`h2h_${home}`] = hw / total;
        probs['h2h_Draw']    = dr / total;
        probs[`h2h_${away}`] = aw / total;

        // Double chance
        probs[`dc_${home}/Draw`]  = (hw + dr) / total;
        probs[`dc_Draw/${away}`]  = (dr + aw) / total;
        probs[`dc_${home}/${away}`] = (hw + aw) / total;
        // also store short forms
        probs['dc_1X'] = (hw + dr) / total;
        probs['dc_X2'] = (dr + aw) / total;
        probs['dc_12'] = (hw + aw) / total;

        // Totals over/under
        for (const line of [0.5, 1.5, 2.5, 3.5, 4.5]) {
            let over = 0;
            for (let h = 0; h <= MAX_GOALS; h++) {
                for (let a = 0; a <= MAX_GOALS; a++) {
                    if (h + a > line) over += joint[h][a];
                }
            }
            probs[`totals_${line}_Over`]  = over;
            probs[`totals_${line}_Under`] = 1 - over;
        }

        // BTTS
        const bttsYes = (1 - Math.exp(-lH)) * (1 - Math.exp(-lA));
        probs['btts_Yes'] = bttsYes;
        probs['btts_No']  = 1 - bttsYes;

        return probs;
    }

    // ── Key builders ──────────────────────────────────────────────────────────

    private buildModelKey(mktKey: string, outcome: any, home: string, away: string): string {
        const name = outcome.name as string;
        switch (mktKey) {
            case 'h2h':
                return `h2h_${name}`;  // name IS the team name or 'Draw'
            case 'double_chance':
                // API can return '1X', 'X2', '12' OR team-name variants
                if (name === '1X' || name === 'X2' || name === '12') return `dc_${name}`;
                return `dc_${name}`;  // team-name variant stored with same key
            case 'totals':
                if (outcome.point == null) return '';
                return `totals_${outcome.point}_${name}`; // name = 'Over' | 'Under'
            case 'btts':
                return `btts_${name}`; // name = 'Yes' | 'No'
            case 'spreads':
                if (outcome.point == null) return '';
                return `spreads_${name}_${outcome.point}`;
            default:
                return '';
        }
    }

    /**
     * Szanse pokrycia handicapu w NFL — tylko dla linii, ktore realnie oferuja
     * bukmacherzy. Matematyka i jej ograniczenia: ./nfl-spread-model.ts
     */
    private computeNflSpreadProbs(pHome: number, bookmakers: any[], home: string, away: string): Record<string, number> {
        const probs: Record<string, number> = {};

        for (const bm of bookmakers) {
            for (const mkt of bm.markets ?? []) {
                if (mkt.key !== 'spreads') continue;
                for (const o of mkt.outcomes ?? []) {
                    if (o.point == null) continue;
                    const side = o.name === home ? 'home' : o.name === away ? 'away' : null;
                    if (!side) continue;
                    probs[`spreads_${o.name}_${o.point}`] = coverProbability(pHome, side, o.point);
                }
            }
        }
        return probs;
    }

    /**
     * Typ przeciwny do podanego. Dla handicapu to ta sama linia z drugiej
     * strony (dom -3.5 → goscie +3.5), dla sumy goli druga strona linii, a w
     * pilce przeciwienstwem „1” jest „X2”, bo remis tez znaczy „gospodarz nie
     * wygral”. Musi sie zgadzac z mirrorOutcome() w web/src/helpers.ts.
     */
    private mirrorOutcome(outcome: string, twoWay: boolean): string | null {
        if (twoWay) {
            if (outcome === 'home') return 'away';
            if (outcome === 'away') return 'home';
        }
        const fixed: Record<string, string> = {
            home: 'X2', X2: 'home', away: '1X', '1X': 'away', draw: '12', '12': 'draw',
            btts_yes: 'btts_no', btts_no: 'btts_yes',
        };
        if (fixed[outcome]) return fixed[outcome];
        const t = /^(over|under)_(\d+(?:\.\d+)?)$/.exec(outcome);
        if (t) return `${t[1] === 'over' ? 'under' : 'over'}_${t[2]}`;
        const sp = /^spread_(home|away)_(-?\d+(?:\.\d+)?)$/.exec(outcome);
        if (sp) return `spread_${sp[1] === 'home' ? 'away' : 'home'}_${-parseFloat(sp[2])}`;
        return null;
    }

    /**
     * Kanoniczny, maszynowy typ zakladu. Musi sie zgadzac z tym, co rozumie
     * front (etykiety w helpers.ts) i `/api/settle` (rozstrzyganie z wyniku).
     * Pusty string = rynek, ktorego nie potrafimy rozliczyc (np. handicap).
     */
    private canonicalOutcome(mktKey: string, outcome: any, home: string, away: string): string {
        const name = String(outcome.name ?? '');
        switch (mktKey) {
            case 'h2h':
                if (name === home) return 'home';
                if (name === away) return 'away';
                if (name === 'Draw') return 'draw';
                return '';
            case 'double_chance':
                if (name === '1X' || name === 'X2' || name === '12') return name;
                if (name === `${home}/Draw`)  return '1X';
                if (name === `Draw/${away}`)  return 'X2';
                if (name === `${home}/${away}`) return '12';
                return '';
            case 'totals': {
                if (outcome.point == null) return '';
                const dir = name === 'Over' ? 'over' : name === 'Under' ? 'under' : '';
                return dir ? `${dir}_${outcome.point}` : '';
            }
            case 'btts':
                if (name === 'Yes') return 'btts_yes';
                if (name === 'No')  return 'btts_no';
                return '';
            case 'spreads': {
                if (outcome.point == null) return '';
                const side = name === home ? 'home' : name === away ? 'away' : '';
                return side ? `spread_${side}_${outcome.point}` : '';
            }
            default:
                return '';
        }
    }

    // ── Labels ────────────────────────────────────────────────────────────────

    private marketLabel(mktKey: string, point?: number): string {
        switch (mktKey) {
            case 'h2h':           return 'Wynik meczu';
            case 'double_chance': return 'Podwójna szansa';
            case 'totals':        return `Suma goli ${point ?? ''}`.trim();
            case 'btts':          return 'Obie drużyny strzelą';
            case 'spreads':       return 'Handicap';
            default:              return mktKey;
        }
    }

    private outcomeLabel(mktKey: string, outcome: any, home: string, away: string): string {
        const name = outcome.name as string;
        if (mktKey === 'h2h') {
            if (name === home) return `${home} wygra`;
            if (name === away) return `${away} wygra`;
            if (name === 'Draw') return 'Remis';
        }
        if (mktKey === 'totals') {
            const dir = name === 'Over' ? 'Ponad' : 'Poniżej';
            return `${dir} ${outcome.point} goli`;
        }
        if (mktKey === 'btts') {
            return name === 'Yes' ? 'Tak — obie drużyny strzelą' : 'Nie — co najmniej jedna nie strzeli';
        }
        if (mktKey === 'spreads') {
            return `${name} ${formatLine(outcome.point as number)}`;
        }
        if (mktKey === 'double_chance') {
            if (name === '1X') return `${home} lub Remis`;
            if (name === 'X2') return `Remis lub ${away}`;
            if (name === '12') return `${home} lub ${away}`;
            return name;
        }
        return name;
    }
}

function poissonPMF(k: number, lambda: number): number {
    if (lambda <= 0) return k === 0 ? 1 : 0;
    let logP = -lambda + k * Math.log(lambda);
    for (let i = 1; i <= k; i++) logP -= Math.log(i);
    return Math.exp(logP);
}
