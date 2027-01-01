# UI copy

Three rules. They came out of one string being rewritten twice, and they are
here so the next person does not have to rediscover them.

### 1. One string answers one question

The API-key panel used to open with this:

> Send as `Authorization: Bearer <token>`. Read tokens may only GET; write
> tokens may change anything the API exposes. Tokens do not expire — revoke
> them here.

Three answers in one paragraph — how to send it, what the scopes mean, whether
it expires. Someone who wanted one of the three had to read all three. Each
answer now sits where its question is asked: the scope hint under the scope
field, the expiry note in the list you revoke from.

### 2. The screen says what to do; the protocol goes in the docs

`Authorization: Bearer` is reference material. When it lives in a label it
rots there, out of sight of whoever updates the real documentation. Put the
mechanism in `site/src/content/docs/`, and leave the screen the thing a person
does next.

The exception is a value they are about to copy. Showing the literal header is
not documentation, it is the value — so that stays.

### 3. Write it to be scanned

Nobody reads a settings screen; they look for one thing. `label: value` beats
a sentence, and a fragment beats a clause.

```
no    만료되지 않으니 여기서 취소하십시오.
yes   만료 없음 · 취소하면 즉시 끊깁니다
```

`—` and parentheses are fine — `브랜치 없음 — 먼저 commit 필요` packs a state
and an action into one line, which is exactly what a label should do. The
problem was never the punctuation.

## What "too AI" turned out to mean

A complete, balanced sentence that covers every case reads as machine-written
even when every word is correct. People writing UI copy leave things out and
put the rest where it is needed. If a string is grammatically perfect prose,
that is the signal to check it against rule 1.

## Practical notes

- `en/common.json` is complete, and every other language has the same keys. The
  app loads only the language that was chosen, so a missing text shows its key.
  `node scripts/check-locales.mjs` finds missing and unused keys, and values, tags
  or plural forms that differ.
- Write texts into the files, not into the components. That includes `title`,
  `aria-label` and `placeholder`. Product names and commands stay as they are.
- Dates and numbers get the language: `toLocaleString(i18n.language)`. A number that is
  written out already goes through `decimal`, for languages with a comma before the decimals.
- Words of other languages are longer. `e2e/tests/54-long-words.spec.ts` opens the
  screens with every text about a third longer than English.
- Vocabulary: our own credentials are **API keys**. A GitHub personal access
  token is a **token**, because that is GitHub's word for it and someone
  looking for an "API key" in GitHub's settings will not find one.

## Adding a language

1. `languages.ts` here and in `api/src/lib/`: the code, and the name its readers use.
   A region only if the language is written in more than one way, as in `zh-CN`.
   `beta: true` until somebody who grew up with the language has read the texts. A beta
   language is used only when it is chosen, never because of the language of the browser.
2. `locales/<code>/common.json`: a copy of the English file, translated. Give each
   counted text the plural forms of the language.
3. `api/src/notify/words/<code>.ts`: what alerts, reports and exported files say.
   Add it to `index.ts` there. Events and causes have the names they have in the app.
4. `node scripts/check-locales.mjs`, then the app itself. Look at the fonts, too:
   `theme.css` picks them.

A version that does not have the language of a saved connection sends its alerts
in English, so going back to an older one stops nothing.
