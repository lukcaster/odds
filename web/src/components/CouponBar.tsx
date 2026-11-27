import { useEffect } from 'react';
import { useApp } from '../store';
import { comboOdds, legsWord } from '../helpers';

/**
 * Pasek budowanego kuponu — wisi nad trescia, dopoki na kuponie cos jest.
 * Dzieki niemu widac stan kuponu przy przechodzeniu miedzy ligami i ekranami.
 */
export function CouponBar() {
  const { coupon, setCouponOpen } = useApp();

  // Pasek jest `fixed`, wiec sam z siebie zaslonilby koniec listy — klasa na
  // body dorzuca ekranom zapas na dole.
  useEffect(() => {
    document.body.classList.add('with-coupon-bar');
    return () => document.body.classList.remove('with-coupon-bar');
  }, []);

  if (!coupon.length) return null;
  const odds = comboOdds(coupon);

  return (
    <div className="coupon-bar" onClick={() => setCouponOpen(true)}>
      <div className="coupon-bar-badge">🎟️ {coupon.length}</div>
      <div className="coupon-bar-txt">
        <div className="coupon-bar-title">Kupon kombo</div>
        <div className="coupon-bar-sub">{coupon.length} {legsWord(coupon.length)} · kurs {odds.toFixed(2)}</div>
      </div>
      <div className="coupon-bar-cta">Otwórz ›</div>
    </div>
  );
}
