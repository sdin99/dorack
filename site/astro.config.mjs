// @ts-check
import { defineConfig } from 'astro/config';
import starlight from '@astrojs/starlight';

// https://astro.build/config
export default defineConfig({
  site: 'https://dorack.dev',
  integrations: [
    starlight({
      title: 'Dorack',
      description:
        'Self-hosted infrastructure map with status, connections and node-linked runbooks.',
      logo: { light: './src/assets/dorack-light.svg', dark: './src/assets/dorack-dark.svg', alt: 'Dorack', replacesTitle: true },
      customCss: [
        '@fontsource-variable/pretendard/dynamic-subset.css',
        '@fontsource-variable/jetbrains-mono',
        './src/styles/dorack.css',
      ],
      favicon: '/favicon.svg',
      // English stays at the root (`/docs/...`), Korean sits under `/ko/`.
      // ‼ `root` is load-bearing. The other way to write this is
      // `defaultLocale: 'en'` with an `en` entry, which moves English to
      // `/en/docs/...` and breaks every link that already exists — the README,
      // the GitHub issues, anything anyone bookmarked. A translation should
      // not be able to move the original.
      defaultLocale: 'root',
      locales: {
        root: { label: 'English', lang: 'en' },
        ko: { label: '한국어', lang: 'ko' },
      },
      social: [
        { icon: 'github', label: 'GitHub', href: 'https://github.com/sdin99/dorack' },
      ],
      // Docs live under /docs/* (content/docs/docs/**). The site root /
      // is a custom landing page (src/pages/index.astro).
      // Entries take the title of the page, in the language of the page.
      sidebar: [
        {
          label: 'Get started',
          translations: { ko: '시작하기' },
          items: ['docs', 'docs/concepts'],
        },
        {
          label: 'Install and operate',
          translations: { ko: '설치와 운영' },
          items: [
            'docs/compose',
            'docs/kubernetes',
            'docs/reverse-proxy',
            'docs/sign-in',
            'docs/users',
            'docs/backup',
          ],
        },
        {
          label: 'Use Dorack',
          translations: { ko: '사용하기' },
          items: [
            'docs/map',
            'docs/monitoring',
            'docs/jobs',
            'docs/notifications',
            'docs/agent',
            'docs/adapters',
            'docs/ai-servers',
            'docs/runbooks',
            'docs/git-sync',
          ],
        },
        {
          label: 'AI and API',
          translations: { ko: 'AI와 API' },
          items: ['docs/ai', 'docs/api'],
        },
        {
          label: 'Reference',
          translations: { ko: '참고' },
          items: ['docs/configuration', 'docs/nodes', 'docs/troubleshooting'],
        },
      ],
    }),
  ],
});
