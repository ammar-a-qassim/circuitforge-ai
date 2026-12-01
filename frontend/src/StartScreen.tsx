// First-run / "New" screen: blank canvas, tested templates, or open a file.
import { useEffect } from "react";
import type { Lang, Strings } from "./i18n";
import { EXAMPLES } from "./model";
import { Icon, Logo } from "./Shell";

const ABOUT: Record<string, { en: string; ar: string; tag: string }> = {
  rc: { en: "5 V step into 1 kΩ / 1 µF. Rise time τ·ln 9.", ar: "نبضة 5 فولت على 1kΩ و1µF. زمن الصعود τ·ln 9.", tag: "Transient" },
  rlc: { en: "Under-damped series RLC rings at 5.03 kHz.", ar: "دائرة RLC متوالية ضعيفة التخميد تهتز عند 5.03kHz.", tag: "Transient" },
  pwm: { en: "1 kHz, 25 % PWM filtered to 1.25 V average.", ar: "إشارة PWM بتردد 1kHz و25٪ تُرشَّح إلى متوسط 1.25 فولت.", tag: "Transient" },
  divider: { en: "Two resistors and a DC operating point.", ar: "مقاومتان ونقطة تشغيل مستمرة.", tag: "DC op" },
};

export function StartScreen({ t, lang, onBlank, onTemplate, onOpen, onClose }: {
  t: Strings; lang: Lang; onBlank: () => void; onTemplate: (key: string) => void; onOpen: () => void; onClose: () => void;
}) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose]);
  return (
    <div className="scrim" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="start" role="dialog" aria-modal="true" aria-labelledby="start-title">
        <div className="start-head">
          <Logo size={34} />
          <div>
            <h2 id="start-title">{t.startTitle}</h2>
            <p className="muted">{t.startLede}</p>
          </div>
          <button className="icon-btn" onClick={onClose} title={t.close} aria-label={t.close}><Icon name="close" /></button>
        </div>
        <div className="start-grid">
          <button className="tile blank" onClick={onBlank}>
            <span className="tile-art"><Icon name="plus" size={28} /></span>
            <b>{t.blank}</b><span className="muted">{t.blankHint}</span>
          </button>
          {Object.entries(EXAMPLES).map(([key, ex]) => (
            <button key={key} className="tile" onClick={() => onTemplate(key)}>
              <span className="tag">{ABOUT[key]?.tag ?? t.templates}</span>
              <b>{ex.label}</b>
              <span className="muted">{ABOUT[key]?.[lang] ?? ""}</span>
            </button>
          ))}
          <button className="tile open" onClick={onOpen}>
            <span className="tile-art"><Icon name="file" size={26} /></span>
            <b>{t.openFile}</b><span className="muted">{t.openHint}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
