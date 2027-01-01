/**
 * Bespoke Concentric-Ripple & Ink-Hairline SVG Icon Library for 작연(雀宴 · Mahjong Party).
 * Zero emojis anywhere in the online experience — every icon shares the exact
 * concentric water-ripple geometry + vermilion seal accent of Jakyeon's visual philosophy.
 */

export type RippleIconName =
  | 'friends'
  | 'spectate'
  | 'paipu'
  | 'rank'
  | 'profile'
  | 'practice'
  | 'discord'
  | 'google'
  | 'bolt'
  | 'afk'
  | 'report'
  | 'play'
  | 'copy'
  | 'sound'
  | 'shield'
  | 'stamp_hello'
  | 'stamp_nice'
  | 'stamp_thanks'
  | 'stamp_sweat'
  | 'stamp_think'
  | 'stamp_gg';

const ICON_PATHS: Record<RippleIconName, string> = {
  friends: `
    <circle cx="9.5" cy="9" r="3" />
    <path d="M4.2 19c.7-3.1 2.8-4.7 5.3-4.7s4.6 1.6 5.3 4.7" />
    <circle cx="16.5" cy="9.8" r="2.3" opacity="0.72" />
    <path d="M16.5 14.3c1.8.2 3.1 1.4 3.6 3.7" opacity="0.72" />
  `,
  spectate: `
    <path d="M2.5 12c2.4-4.2 5.7-6.2 9.5-6.2s7.1 2 9.5 6.2c-2.4 4.2-5.7 6.2-9.5 6.2S4.9 16.2 2.5 12Z" />
    <circle cx="12" cy="12" r="3.4" />
    <circle cx="12" cy="12" r="1.2" fill="currentColor" stroke="none" />
  `,
  paipu: `
    <rect x="4.5" y="3.5" width="15" height="17" rx="2.2" />
    <line x1="8" y1="8.2" x2="16" y2="8.2" />
    <line x1="8" y1="12" x2="16" y2="12" />
    <line x1="8" y1="15.8" x2="13" y2="15.8" />
    <rect x="14.6" y="14.6" width="2.4" height="2.4" rx="0.4" fill="#e8453c" stroke="none" />
  `,
  rank: `
    <circle cx="12" cy="10" r="6.2" />
    <circle cx="12" cy="10" r="3.1" opacity="0.65" />
    <circle cx="12" cy="10" r="1.1" fill="currentColor" stroke="none" />
    <path d="M8.8 15.6 7.4 21l4.6-2.1L16.6 21l-1.4-5.4" />
  `,
  profile: `
    <circle cx="12" cy="12" r="9.2" opacity="0.42" />
    <circle cx="12" cy="9.4" r="3.1" />
    <path d="M6.8 18.4c1.1-2.6 3-3.9 5.2-3.9s4.1 1.3 5.2 3.9" />
  `,
  practice: `
    <rect x="5" y="3.5" width="14" height="17" rx="2.4" />
    <circle cx="12" cy="12" r="4.2" />
    <circle cx="12" cy="12" r="1.5" fill="#e8453c" stroke="none" />
  `,
  discord: `
    <path fill="currentColor" stroke="none" d="M19.8 5.4A16.5 16.5 0 0 0 15.7 4c-.2.3-.4.8-.5 1.1a15.3 15.3 0 0 0-6.4 0C8.7 4.8 8.5 4.3 8.3 4a16.4 16.4 0 0 0-4.1 1.4C1.6 9.3.9 13.1 1.2 16.8a16.6 16.6 0 0 0 5 2.6c.4-.6.8-1.2 1.1-1.9-.6-.2-1.2-.5-1.7-.9.1-.1.3-.2.4-.3 3.3 1.5 6.8 1.5 10 0 .1.1.3.2.4.3-.5.4-1.1.7-1.7.9.3.7.7 1.3 1.1 1.9a16.5 16.5 0 0 0 5-2.6c.4-4.3-.7-8.1-2.8-11.4ZM8.6 14.5c-1 0-1.8-.9-1.8-2s.8-2 1.8-2 1.8.9 1.8 2-.8 2-1.8 2Zm6.8 0c-1 0-1.8-.9-1.8-2s.8-2 1.8-2 1.8.9 1.8 2-.8 2-1.8 2Z" />
  `,
  google: `
    <path fill="#4285F4" stroke="none" d="M21.8 12.23c0-.72-.06-1.42-.19-2.09H12v3.96h5.5a4.7 4.7 0 0 1-2.04 3.09v2.57h3.3c1.93-1.78 3.04-4.4 3.04-7.53Z" />
    <path fill="#34A853" stroke="none" d="M12 22c2.75 0 5.06-.91 6.75-2.46l-3.3-2.57c-.91.61-2.08.98-3.45.98-2.65 0-4.9-1.79-5.7-4.2H2.89v2.65A10 10 0 0 0 12 22Z" />
    <path fill="#FBBC05" stroke="none" d="M6.3 13.75a6.03 6.03 0 0 1 0-3.5V7.6H2.89a10 10 0 0 0 0 8.8l3.41-2.65Z" />
    <path fill="#EA4335" stroke="none" d="M12 6.05c1.5 0 2.84.51 3.9 1.52l2.92-2.92C17.05 2.99 14.74 2 12 2A10 10 0 0 0 2.89 7.6l3.41 2.65c.8-2.41 3.05-4.2 5.7-4.2Z" />
  `,
  bolt: `
    <circle cx="12" cy="12" r="9.2" opacity="0.32" />
    <path d="M13.2 4.5 7.4 13h4.4l-1 6.5 5.8-8.5h-4.4l1-6.5Z" fill="currentColor" stroke="none" />
  `,
  afk: `
    <circle cx="12" cy="12" r="9" />
    <path d="M12 7.5V12l3.2 2" />
  `,
  report: `
    <path d="M12 3.8 20.6 19H3.4L12 3.8Z" />
    <line x1="12" y1="9.4" x2="12" y2="13.8" />
    <circle cx="12" cy="16.4" r="0.9" fill="currentColor" stroke="none" />
  `,
  play: `
    <polygon points="8,5.5 19,12 8,18.5" fill="currentColor" stroke="none" />
  `,
  copy: `
    <rect x="8" y="8" width="11.5" height="12" rx="1.8" />
    <path d="M16 8V5.8A1.8 1.8 0 0 0 14.2 4H6.3A1.8 1.8 0 0 0 4.5 5.8v9.4A1.8 1.8 0 0 0 6.3 17H8" />
  `,
  sound: `
    <path d="M4.5 9.5h3.8l4.7-4v13l-4.7-4H4.5v-5Z" />
    <path d="M16.2 8.8a4.5 4.5 0 0 1 0 6.4" />
    <path d="M18.8 6.4a8 8 0 0 1 0 11.2" opacity="0.65" />
  `,
  shield: `
    <path d="M12 3.2 19 6v5.5c0 4.4-2.9 7.8-7 9.3-4.1-1.5-7-4.9-7-9.3V6l7-2.8Z" />
    <circle cx="12" cy="11.5" r="2.6" />
  `,
  stamp_hello: `
    <circle cx="12" cy="12" r="8.6" opacity="0.35" />
    <circle cx="12" cy="12" r="4.6" />
    <circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none" />
  `,
  stamp_nice: `
    <circle cx="12" cy="12" r="8.6" />
    <path d="M8.2 12.4 10.8 15l5-5.6" />
  `,
  stamp_thanks: `
    <circle cx="12" cy="12" r="8.6" opacity="0.35" />
    <path d="M7.5 13c1.2 2.4 3 3.5 4.5 3.5s3.3-1.1 4.5-3.5" />
    <circle cx="9.2" cy="9.6" r="1" fill="currentColor" stroke="none" />
    <circle cx="14.8" cy="9.6" r="1" fill="currentColor" stroke="none" />
  `,
  stamp_sweat: `
    <path d="M12 4.5c3.4 4.4 5.2 7.2 5.2 9.6a5.2 5.2 0 1 1-10.4 0c0-2.4 1.8-5.2 5.2-9.6Z" />
    <circle cx="12" cy="14.4" r="2" opacity="0.55" />
  `,
  stamp_think: `
    <circle cx="12" cy="12" r="8.6" opacity="0.4" />
    <circle cx="8" cy="12" r="1.2" fill="currentColor" stroke="none" />
    <circle cx="12" cy="12" r="1.2" fill="currentColor" stroke="none" />
    <circle cx="16" cy="12" r="1.2" fill="currentColor" stroke="none" />
  `,
  stamp_gg: `
    <path d="M5 10h11v4.2a4.5 4.5 0 0 1-4.5 4.5h-2A4.5 4.5 0 0 1 5 14.2V10Z" />
    <path d="M16 11h1.6a2 2 0 0 1 0 4H16" />
    <path d="M8.5 6.8c.5-.9.5-1.6 0-2.3M12 6.8c.5-.9.5-1.6 0-2.3" opacity="0.65" />
  `,
};

export function renderRippleIcon(name: RippleIconName, size = 18, cls = ''): string {
  return `<svg class="mp-rico ${cls}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON_PATHS[name]}</svg>`;
}
