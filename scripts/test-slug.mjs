// The ids that names turn into, for nodes and for the files of runbooks.
import assert from "node:assert/strict";
import { romanize } from "../api/dist/lib/romanize.js";
import { slugify, titleSlug, uniqueSlug } from "../api/dist/lib/slug.js";

// Most of these are examples of the standard itself.
for (const [korean, latin] of Object.entries({
  구미: "gumi", 영동: "yeongdong", 백암: "baegam", 옥천: "okcheon", 합덕: "hapdeok", 호법: "hobeop", 월곶: "wolgot", 벚꽃: "beotkkot", 한밭: "hanbat", 구리: "guri", 설악: "seorak", 칠곡: "chilgok", 임실: "imsil", 울릉: "ulleung", 대관령: "daegwallyeong",
  백마: "baengma", 종로: "jongno", 왕십리: "wangsimni", 별내: "byeollae", 신라: "silla", 해돋이: "haedoji", 같이: "gachi", 좋고: "joko", 놓다: "nota", 잡혀: "japhyeo", 압구정: "apgujeong", 낙동강: "nakdonggang", 합정: "hapjeong", 팔당: "paldang", 샛별: "saetbyeol", 울산: "ulsan",
  독립문: "dongnimmun", 속리산: "songnisan", 집현전: "jiphyeonjeon", 묵호: "mukho", 서울: "seoul", 부엌: "bueok", 없음: "eopseum", 읽기: "ilgi", 좋아: "joa", 좋습니다: "joseumnida", 합니다: "hamnida", 읽어: "ilgeo", 많아: "mana", 않는: "anneun", 싫어: "sireo", 끓는: "kkeulleun", 값이: "gapsi", 앉아: "anja", 닭: "dak", 삶: "sam", 여덟: "yeodeol", 있는: "inneun", 했을: "haesseul", 강아지: "gangaji", 의자: "uija",
})) assert.equal(romanize(korean), latin, korean);
assert.equal(romanize("거실 공유기 2호 (NAS)"), "geosil gongyugi 2ho (NAS)");
assert.equal(romanize("거실".normalize("NFD")), "geosil", "as a Mac writes it");
assert.equal(romanize("ㅋㅋ リビング 客厅 Küche"), "ㅋㅋ リビング 客厅 Küche");

for (const [name, id] of [["거실 공유기", "geosil-gongyugi"], ["새 서버", "sae-seobeo"], ["NAS 백업", "nas-baegeop"], ["거실 공유기 (copy)", "geosil-gongyugi-copy"], ["web-01", "web-01"], ["My  Server!", "my-server"], ["リビング", ""], ["---", ""], ["", ""]]) assert.equal(slugify(name), id, name);
for (const [title, id] of [["사진 백업이 실패했을 때", "sajin-baegeobi-silpaehaesseul-ttae"], ["DB 복원", "db-bogwon"], ["Café_restore", "cafe-restore"], ["バックアップ", "untitled"], ["!!!", "untitled"]]) assert.equal(titleSlug(title), id, title);
// A long name still makes an id that can be saved, and it does not end in the middle of a word.
const long = "아주 긴 이름을 가진 서버 ".repeat(20), node = slugify(long), title = titleSlug(long);
assert(node.length <= 100 && node.length > 80 && title.length <= 80 && title.length > 60, node.length + " " + title.length);
for (const id of [node, title]) assert(["aju", "gin", "ireumeul", "gajin", "seobeo"].includes(id.split("-").at(-1)), id);
assert.equal(slugify("가".repeat(100)).length, 100);
assert.equal(uniqueSlug("geosil", new Set(["geosil", "geosil-1"])), "geosil-2");
console.log("ok: ids made from names, in Korean as well");
