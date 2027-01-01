import { langOf, type Lang } from "../../lib/languages.js";
import { en } from "./en.js";
import { ja } from "./ja.js";
import { ko } from "./ko.js";

export type Words = typeof en;
const texts: Record<Lang, Words> = { en, ja, ko };
/** In English when a newer version saved a language that is not here. */
export const textsOf = (lang: string) => texts[langOf(lang)];
