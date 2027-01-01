import { langOf, type Lang } from "../../lib/languages.js";
import { de } from "./de.js";
import { en } from "./en.js";
import { ja } from "./ja.js";
import { ko } from "./ko.js";
import { zhCN } from "./zh-CN.js";

export type Words = typeof en;
const texts: Record<Lang, Words> = { de, en, ja, ko, "zh-CN": zhCN };
/** In English when a newer version saved a language that is not here. */
export const textsOf = (lang: string) => texts[langOf(lang)];
