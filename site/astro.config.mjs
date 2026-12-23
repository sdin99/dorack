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
        'Self-hosted homelab map with status, connections and node-linked runbooks.',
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
      sidebar: [
        {
          label: 'Start here',
          items: [
            { label: 'Quickstart', slug: 'docs' },
            { label: 'Concepts', slug: 'docs/concepts' },
          ],
        },
        {
          label: 'Deploy',
          items: [{ label: 'Kubernetes', slug: 'docs/kubernetes' }],
        },
        {
          label: 'Adapters',
          items: [
            { label: 'Agent', slug: 'docs/agent' },
            { label: 'Probes & adapters', slug: 'docs/adapters' },
          ],
        },
        {
          label: 'Reference',
          items: [
            { label: 'Node types & meta', slug: 'docs/nodes' },
            { label: 'Configuration', slug: 'docs/configuration' },
            { label: 'Sign-in', slug: 'docs/sign-in' },
            { label: 'API keys', slug: 'docs/api' },
            { label: 'Troubleshooting', slug: 'docs/troubleshooting' },
          ],
        },
      ],
    }),
  ],
});
