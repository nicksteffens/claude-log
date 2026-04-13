import { defineConfig } from 'astro/config';
import starlight from '@astrojs/starlight';

export default defineConfig({
  site: 'https://nicksteffens.github.io',
  base: '/claude-log',
  integrations: [
    starlight({
      title: 'Claude Log',
      description: 'Daily log of AI-assisted development sessions by Nick Steffens',
      social: [
        { icon: 'github', label: 'GitHub', href: 'https://github.com/nicksteffens/claude-log' },
      ],
      sidebar: [
        { label: 'Home', link: '/' },
        { label: 'Timeline', link: '/timeline/' },
        { label: 'Tags', link: '/tags/' },
        {
          label: '2026',
          autogenerate: { directory: '2026', collapsed: true },
        },
        {
          label: '2025',
          autogenerate: { directory: '2025', collapsed: true },
        },
      ],
    }),
  ],
});
