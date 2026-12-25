// Mail services whose SMTP settings are public, so an address and a password are enough.

import type { MailAccount } from "./data-source/api";

export type Security = "starttls" | "tls" | "none";
export type MailServer = { host: string; port: number; security: Security };
export type MailService = MailServer & { hint: "google" | "naver" | "kakao" | "apple"; help: string };

const google = { host: "smtp.gmail.com", port: 587, security: "starttls", hint: "google", help: "https://myaccount.google.com/apppasswords" } as const;
const naver = { host: "smtp.naver.com", port: 465, security: "tls", hint: "naver", help: "https://help.naver.com/service/30029/contents/21344?lang=ko" } as const;
const daum = { host: "smtp.daum.net", port: 465, security: "tls", hint: "kakao", help: "https://cs.daum.net/faq/service/43/category/9234/detail/24081" } as const;
const apple = { host: "smtp.mail.me.com", port: 587, security: "starttls", hint: "apple", help: "https://support.apple.com/102654" } as const;
const services: Record<string, MailService> = {
  "gmail.com": google, "googlemail.com": google, "naver.com": naver, "daum.net": daum, "hanmail.net": daum,
  "kakao.com": { ...daum, host: "smtp.kakao.com" }, "icloud.com": apple, "me.com": apple, "mac.com": apple,
};
// Microsoft takes no password there, only a sign-in on its own page.
const microsoft = ["outlook.com", "outlook.kr", "outlook.co.kr", "hotmail.com", "hotmail.co.kr", "live.com", "live.co.kr", "msn.com"];

const domainOf = (address: string) => address.trim().toLowerCase().split("@")[1] ?? "";
export const mailServiceOf = (address: string): MailService | undefined => Object.hasOwn(services, domainOf(address)) ? services[domainOf(address)] : undefined;
export const isMicrosoft = (address: string) => microsoft.includes(domainOf(address));
/** While somebody is still typing, "gmail.co" may become "gmail.com". Once the address was left, it is final. */
export function isOtherService(address: string, left: boolean) {
  const domain = domainOf(address), known = [...Object.keys(services), ...microsoft];
  return left ? !known.includes(domain) : /\.[^.]{2,}$/.test(domain) && !known.some(one => one.startsWith(domain));
}
/** The end of the secret that an account at Microsoft 365 uses, in its last 30 days and after it. */
export function secretEnds(account?: MailAccount | null) {
  if (!account || !("tenant" in account)) return null;
  const [year, month, day] = account.expires.split("-").map(Number), at = (days: number) => new Date(year, month - 1, day + days);
  const now = Date.now(), over = now >= at(1).getTime();
  return now < at(-30).getTime() ? null : { address: account.address, date: at(0), over, since: at(over ? 0 : -30).getTime() };
}
export const usualPort: Record<Security, number> = { starttls: 587, tls: 465, none: 25 };
