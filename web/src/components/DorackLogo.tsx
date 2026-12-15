// C1 lockup. Outlined lettering keeps the brand independent of font loading.
export function DorackLogo() {
  return (
    <svg className="dorack-logo" role="img" aria-label="Dorack" viewBox="0 0 300 64">
      <path d="M16 7H43V16H16V35H42V44H16Q7 44 7 35V16Q7 7 16 7Z" fill="var(--primary)" />
      <path d="M21 21H48Q57 21 57 30V35Q57 44 48 44H30V49H57V58H30Q21 58 21 49V35H48V30H21Z" fill="var(--brand-teal)" />
      <path d="M21 35H42V44H30Z" fill="var(--brand-overlap)" />
      <g className="dorack-wordmark" transform="translate(68 5)" fill="currentColor" fillRule="evenodd">
        <path transform="translate(0 0)" d="M29 1H40V50H30V46Q26 51 18 51C8 51 1 43 1 32S8 13 18 13Q26 13 29 18ZM20 23A9 9 0 1 1 20 41A9 9 0 1 1 20 23Z" />
        <path transform="translate(42 0)" d="M20 13A19 19 0 1 0 20 51A19 19 0 1 0 20 13ZM20 23A9 9 0 1 1 20 41A9 9 0 1 1 20 23Z" />
        <path transform="translate(82 0)" d="M2 14H12V20Q16 12 26 14V24C16 23 13 27 13 35V50H2Z" />
        <path transform="translate(109 0)" d="M30 14H40V50H30V46Q26 51 18 51C8 51 1 43 1 32S8 13 18 13Q26 13 30 18ZM20 22.5C15 22.5 12 26 12 32S15 41.5 20 41.5S29 38 29 32S25 22.5 20 22.5Z" />
        <path transform="translate(151 0)" d="M39 28H28Q26 22.5 20 22.5C15 22.5 12 26 12 32S15 41.5 20 41.5Q26 41.5 28 36H39Q36 51 20 51C9 51 1 44 1 32S9 13 20 13Q36 13 39 28Z" />
        <path transform="translate(191 0)" d="M2 1H13V28L26 14H39L24 30L40 50H27L17 37L13 41V50H2Z" />
      </g>
    </svg>
  );
}
