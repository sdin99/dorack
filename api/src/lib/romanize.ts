// Hangul in Latin letters, so that an id made from a Korean name can be read.
// Follows the Revised Romanization of Korean, with the sounds that change
// between two syllables of a word. Pure.

const FIRST = ["g", "kk", "n", "d", "tt", "r", "m", "b", "pp", "s", "ss", "", "j", "jj", "ch", "k", "t", "p", "h"];
const VOWEL = ["a", "ae", "ya", "yae", "eo", "e", "yeo", "ye", "o", "wa", "wae", "oe", "yo", "u", "wo", "we", "wi", "yu", "eu", "ui", "i"];
// What ends a syllable: how it sounds there, what stays before a vowel, and what moves over to it.
const LAST: [sound: string, stays: string, moves: string][] = [["", "", ""], ["k", "", "g"], ["k", "", "kk"], ["k", "k", "s"], ["n", "", "n"], ["n", "n", "j"], ["n", "", "n"],
  ["t", "", "d"], ["l", "", "r"], ["k", "l", "g"], ["m", "l", "m"], ["l", "l", "b"], ["l", "l", "s"], ["l", "l", "t"], ["p", "l", "p"], ["l", "", "r"], ["m", "", "m"],
  ["p", "", "b"], ["p", "p", "s"], ["t", "", "s"], ["t", "", "ss"], ["ng", "ng", ""], ["t", "", "j"], ["t", "", "ch"], ["k", "", "k"], ["t", "", "t"], ["p", "", "p"], ["t", "", ""]];
const WITH_H = new Set([6, 15, 27]), I = 20;
const NASAL: Record<string, string> = { k: "ng", t: "n", p: "m" }, STRONG: Record<string, string> = { g: "k", d: "t", j: "ch" };

/** How the end of one syllable and the start of the next one sound together. */
function between(last: number, first: number, vowel: number): [string, string] {
  const [sound, stays, moves] = LAST[last], start = FIRST[first];
  if (!last) return ["", start];
  if (!start) return vowel === I && (moves === "d" || moves === "t") ? [stays, moves === "d" ? "j" : "ch"] : [stays, moves];
  if (WITH_H.has(last) && STRONG[start]) return [last === 27 ? "" : sound, STRONG[start]];
  if (last === 27 && start.startsWith("s")) return ["", start];
  if (last === 9 && start === "g") return ["l", start];
  if (start === "n" || start === "m") return sound === "l" && start === "n" ? ["l", "l"] : [NASAL[sound] ?? sound, start];
  if (start === "r") return sound === "n" || sound === "l" ? ["l", "l"] : [NASAL[sound] ?? sound, "n"];
  return [sound, start];
}

const word = (text: string) => {
  const parts = [...text].map(letter => letter.charCodeAt(0) - 0xac00).map(code => [Math.floor(code / 588), Math.floor(code / 28) % 21, code % 28]);
  return parts.map(([first, vowel, last], i) => {
    const next = parts[i + 1], end = next ? between(last, next[0], next[1])[0] : LAST[last][0];
    return (i ? between(parts[i - 1][2], first, vowel)[1] : FIRST[first]) + VOWEL[vowel] + end;
  }).join("");
};

/** Everything else stays as it is. A Mac may write the letters of a syllable one by one. */
export const romanize = (text: string) => text.replace(/[\u1100-\u11ff]+/g, letters => letters.normalize("NFC")).replace(/[가-힣]+/g, word);
