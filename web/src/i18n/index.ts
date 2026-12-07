import i18n from "i18next";
import type { TFunction } from "i18next";
import LanguageDetector from "i18next-browser-languagedetector";
import moment from "moment";
import "moment/dist/locale/de";
import "moment/dist/locale/es";
import "moment/dist/locale/fr";
import "moment/dist/locale/pt";
import "moment/dist/locale/pt-br";
import de from "./locales/de.json";
import en from "./locales/en.json";
import es from "./locales/es.json";
import fr from "./locales/fr.json";
import ptBR from "./locales/pt-BR.json";
import ptPT from "./locales/pt-PT.json";

/** Every language the app ships a translation for. */
export type Language = "en" | "fr" | "pt-BR" | "pt-PT" | "es" | "de";

/** The language picker's options. Each name is written in its own language. */
export const LANGUAGES: ReadonlyArray<{ id: Language; label: string }> = [
  { id: "en", label: "English" },
  { id: "fr", label: "Français" },
  { id: "pt-BR", label: "Português (Brasil)" },
  { id: "pt-PT", label: "Português (Portugal)" },
  { id: "es", label: "Español" },
  { id: "de", label: "Deutsch" },
];

// pt-PT comes before pt-BR so a bare "pt" from the browser resolves to
// European Portuguese.
const SUPPORTED: readonly Language[] = ["en", "fr", "pt-PT", "pt-BR", "es", "de"];

/** Where the picker remembers a choice; the detector reads and writes it. */
export const LANGUAGE_STORAGE_KEY = "little-log.language";

/** moment's locale ids differ from BCP 47 for the two Portuguese variants. */
const MOMENT_LOCALES: Record<Language, string> = {
  en: "en",
  fr: "fr",
  "pt-BR": "pt-br",
  "pt-PT": "pt",
  es: "es",
  de: "de",
};

void i18n.use(LanguageDetector).init({
  resources: {
    en: { translation: en },
    fr: { translation: fr },
    "pt-BR": { translation: ptBR },
    "pt-PT": { translation: ptPT },
    es: { translation: es },
    de: { translation: de },
  },
  supportedLngs: [...SUPPORTED],
  fallbackLng: { pt: ["pt-PT"], default: ["en"] },
  // A browser reporting a regional tag (en-GB, fr-CA, es-419) gets the base
  // language, while pt-BR and pt-PT still match exactly.
  nonExplicitSupportedLngs: false,
  initAsync: false,
  interpolation: { escapeValue: false },
  detection: {
    order: ["localStorage", "navigator"],
    caches: ["localStorage"],
    lookupLocalStorage: LANGUAGE_STORAGE_KEY,
    // Browsers report regional tags (en-GB, fr-CA). Keep the two Portuguese
    // variants exact and fold everything else to its base language, so the
    // first navigator preference wins instead of a later exact match.
    convertDetectedLanguage: normalizeDetectedLanguage,
  },
});

/** Translate a key. Interpolate with `{{name}}`; pluralise with `count`. */
export const t: TFunction = i18n.t.bind(i18n);

/** The language in use, always one the picker can show. */
export function currentLanguage(): Language {
  const language = i18n.resolvedLanguage ?? i18n.language;
  return isLanguage(language) ? language : "en";
}

/** BCP 47 tag for Intl and `<html lang>`. */
export function intlLocale(): string {
  return currentLanguage();
}

export function setLanguage(language: Language): Promise<unknown> {
  return i18n.changeLanguage(language);
}

/** Subscribe to language changes; returns an unsubscribe function. */
export function onLanguageChange(listener: () => void): () => void {
  i18n.on("languageChanged", listener);
  return () => i18n.off("languageChanged", listener);
}

/** Mirror the choice onto the document and the date formatters. */
function applyLanguage(): void {
  const language = currentLanguage();
  document.documentElement.lang = language;
  moment.locale(MOMENT_LOCALES[language]);
}

i18n.on("languageChanged", applyLanguage);
// `init` has already run synchronously (initAsync: false), so this is safe.
applyLanguage();

function isLanguage(value: string | undefined): value is Language {
  return !!value && (SUPPORTED as readonly string[]).includes(value);
}

function normalizeDetectedLanguage(language: string): string {
  const lower = language.toLowerCase();
  const exact = SUPPORTED.find((supported) => supported.toLowerCase() === lower);
  if (exact) return exact;
  if (lower === "pt" || lower.startsWith("pt-")) {
    return lower.includes("-br") ? "pt-BR" : "pt-PT";
  }
  for (const base of ["en", "fr", "es", "de"] as const) {
    if (lower === base || lower.startsWith(`${base}-`)) return base;
  }
  return language;
}
