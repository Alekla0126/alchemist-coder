import type { Locale } from './api';

/** Keep the old internal mode ID for compatibility, but use the new label in every language. */
export const researchLabels: Record<Locale, string> = {
  en: 'Research', es: 'Investigación', 'pt-BR': 'Pesquisa', fr: 'Recherche',
  de: 'Recherche', it: 'Ricerca', ru: 'Исследование', ja: 'リサーチ',
  ko: '리서치', 'zh-CN': '研究', hi: 'अनुसंधान',
};
