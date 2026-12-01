'use client';
import { useLangStore, useT } from '../lib/i18n';

/** TH / EN segmented switch. */
export default function LanguageToggle() {
  const { lang, setLang } = useLangStore();
  const t = useT();
  return (
    <div className="flex items-center justify-between bg-slate-900/60 border border-slate-800/80 p-4 rounded-2xl">
      <span className="text-white font-bold text-sm">🌐 {t('ภาษา')} / Language</span>
      <div className="flex bg-slate-800 rounded-xl p-1 text-xs font-black">
        {(['th', 'en'] as const).map((l) => (
          <button
            key={l}
            onClick={() => setLang(l)}
            aria-pressed={lang === l}
            className={`px-3 py-1.5 rounded-lg transition-all ${lang === l ? 'bg-emerald-500 text-slate-950' : 'text-slate-400'}`}
          >
            {l === 'th' ? 'ไทย' : 'EN'}
          </button>
        ))}
      </div>
    </div>
  );
}
