const FONT_STACKS = {
  modern: "Inter, ui-sans-serif, system-ui, -apple-system, 'Segoe UI', sans-serif",
  serif: "Georgia, Cambria, 'Times New Roman', serif",
  mono: "'Courier New', ui-monospace, SFMono-Regular, Menlo, monospace"
};

const CORNER_RADII = {
  round: '16px',
  soft: '11px',
  square: '4px'
};

const BASE_PALETTE = {
  bg: '#0a0d10',
  panel: '#12171c',
  panel2: '#182028',
  ink: '#edf2f5',
  muted: '#91a0ab',
  line: '#28343e',
  accent: '#f2b84b',
  accentInk: '#1b1304',
  soft: '#0e1317',
  inputBg: '#0d1216'
};

function preset({ id, name, description, scheme = 'dark', font = 'modern', corners = 'round', colors }) {
  return {
    id,
    name,
    description,
    scheme,
    font,
    corners,
    vars: {
      ...BASE_PALETTE,
      ...colors,
      radius: CORNER_RADII[corners],
      font: FONT_STACKS[font],
      scheme
    }
  };
}

export const STATION_THEMES = [
  preset({
    id: 'midnight-amber',
    name: 'Midnight Amber',
    description: 'Warm amber on deep charcoal',
    colors: {
      bg: '#0a0d10', panel: '#12171c', panel2: '#182028', soft: '#0e1317', inputBg: '#0d1216',
      ink: '#edf2f5', muted: '#91a0ab', line: '#28343e', accent: '#f2b84b', accentInk: '#1b1304'
    }
  }),
  preset({
    id: 'electric-cyan',
    name: 'Electric Cyan',
    description: 'Bright cyan on midnight blue',
    colors: {
      bg: '#06131a', panel: '#0c1f2b', panel2: '#123041', soft: '#0a1a24', inputBg: '#06141d',
      ink: '#eaf9ff', muted: '#8bb4c6', line: '#1e485c', accent: '#35d6f5', accentInk: '#032027'
    }
  }),
  preset({
    id: 'sunset-coral',
    name: 'Sunset Coral',
    description: 'Coral and plum for late-night shows',
    colors: {
      bg: '#160d12', panel: '#21131c', panel2: '#2e1b27', soft: '#1b1018', inputBg: '#130b10',
      ink: '#fff1ea', muted: '#c3a5a4', line: '#4b2f3c', accent: '#ff8a5c', accentInk: '#2a0f05'
    }
  }),
  preset({
    id: 'forest-signal',
    name: 'Forest Signal',
    description: 'Clear green on deep forest',
    corners: 'soft',
    colors: {
      bg: '#08120d', panel: '#0f1f17', panel2: '#163024', soft: '#0c1912', inputBg: '#07130d',
      ink: '#ecf8ef', muted: '#8fb29c', line: '#28503b', accent: '#6ee7a0', accentInk: '#052414'
    }
  }),
  preset({
    id: 'royal-purple',
    name: 'Royal Purple',
    description: 'Soft serif typography with violet accents',
    font: 'serif',
    corners: 'soft',
    colors: {
      bg: '#100b1c', panel: '#1a1230', panel2: '#261a45', soft: '#150e27', inputBg: '#0d0917',
      ink: '#f3edff', muted: '#aba0c9', line: '#423563', accent: '#c59bff', accentInk: '#210d42'
    }
  }),
  preset({
    id: 'daylight',
    name: 'Daylight',
    description: 'Bright, friendly paper palette',
    scheme: 'light',
    colors: {
      bg: '#f6f1e7', panel: '#fffdf8', panel2: '#ece4d5', soft: '#f9f5ed', inputBg: '#ffffff',
      ink: '#1d2328', muted: '#65717a', line: '#d6cdbd', accent: '#b45309', accentInk: '#ffffff'
    }
  })
];

export const STATION_THEME_IDS = new Set([...STATION_THEMES.map((theme) => theme.id), 'custom']);
export const BACKGROUND_MODES = new Set(['color', 'photo', 'album-art']);
export const DEFAULT_STATION_STYLE = Object.freeze({
  themeId: 'midnight-amber',
  accent: '',
  background: '',
  text: '',
  font: '',
  corners: '',
  backgroundMode: 'color'
});

function clampByte(value) {
  return Math.max(0, Math.min(255, Math.round(value)));
}

function hexToRgb(hex) {
  const value = String(hex || '').replace('#', '');
  return {
    r: parseInt(value.slice(0, 2), 16),
    g: parseInt(value.slice(2, 4), 16),
    b: parseInt(value.slice(4, 6), 16)
  };
}

function rgbToHex({ r, g, b }) {
  return `#${[r, g, b].map((value) => clampByte(value).toString(16).padStart(2, '0')).join('')}`;
}

function mixHex(a, b, weightB) {
  const left = hexToRgb(a);
  const right = hexToRgb(b);
  return rgbToHex({
    r: left.r + (right.r - left.r) * weightB,
    g: left.g + (right.g - left.g) * weightB,
    b: left.b + (right.b - left.b) * weightB
  });
}

function luminance(hex) {
  const { r, g, b } = hexToRgb(hex);
  const channels = [r, g, b].map((value) => {
    const c = value / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

export function isHexColor(value) {
  return /^#[0-9a-fA-F]{6}$/.test(String(value || ''));
}

export function normalizeStoredStationStyle(style) {
  const stored = style && typeof style === 'object' ? style : {};
  const themeId = STATION_THEME_IDS.has(stored.themeId) ? stored.themeId : DEFAULT_STATION_STYLE.themeId;
  return {
    themeId,
    accent: isHexColor(stored.accent) ? stored.accent.toLowerCase() : '',
    background: isHexColor(stored.background) ? stored.background.toLowerCase() : '',
    text: isHexColor(stored.text) ? stored.text.toLowerCase() : '',
    font: Object.hasOwn(FONT_STACKS, stored.font) ? stored.font : '',
    corners: Object.hasOwn(CORNER_RADII, stored.corners) ? stored.corners : '',
    backgroundMode: BACKGROUND_MODES.has(stored.backgroundMode) ? stored.backgroundMode : 'color'
  };
}

export function validateStationStyle(body = {}, currentStyle = DEFAULT_STATION_STYLE) {
  const current = normalizeStoredStationStyle(currentStyle);
  const themeId = body.themeId !== undefined ? String(body.themeId) : current.themeId;
  if (!STATION_THEME_IDS.has(themeId)) return { error: 'Unknown station theme' };
  const backgroundMode = String(body.backgroundMode ?? current.backgroundMode ?? 'color');
  if (!BACKGROUND_MODES.has(backgroundMode)) return { error: 'Background style must be color, photo, or album-art' };
  if (themeId !== 'custom') {
    const presetTheme = STATION_THEMES.find((theme) => theme.id === themeId);
    return {
      style: {
        themeId,
        accent: '',
        background: '',
        text: '',
        font: presetTheme.font,
        corners: presetTheme.corners,
        backgroundMode
      }
    };
  }

  const base = STATION_THEMES[0].vars;
  const accent = String(body.accent ?? current.accent ?? base.accent).toLowerCase();
  const background = String(body.background ?? current.background ?? base.bg).toLowerCase();
  const text = String(body.text ?? current.text ?? base.ink).toLowerCase();
  for (const [label, value] of [['Brand color', accent], ['Background color', background], ['Text color', text]]) {
    if (!isHexColor(value)) return { error: `${label} must be a 6-digit hex color like #f2b84b` };
  }
  const font = String(body.font ?? current.font ?? 'modern');
  const corners = String(body.corners ?? current.corners ?? 'round');
  if (!Object.hasOwn(FONT_STACKS, font)) return { error: 'Font style must be modern, serif, or mono' };
  if (!Object.hasOwn(CORNER_RADII, corners)) return { error: 'Corner style must be round, soft, or square' };
  return { style: { themeId: 'custom', accent, background, text, font, corners, backgroundMode } };
}

export function resolveStationTheme(styleInput) {
  const style = normalizeStoredStationStyle(styleInput);
  if (style.themeId !== 'custom') {
    const theme = STATION_THEMES.find((item) => item.id === style.themeId) || STATION_THEMES[0];
    return { ...theme, vars: { ...theme.vars } };
  }

  const base = STATION_THEMES[0].vars;
  const bg = style.background || base.bg;
  const ink = style.text || base.ink;
  const accent = style.accent || base.accent;
  const font = style.font || 'modern';
  const corners = style.corners || 'round';
  const scheme = luminance(bg) > 0.5 ? 'light' : 'dark';
  const accentInk = luminance(accent) > 0.55 ? '#15110a' : '#ffffff';
  return {
    id: 'custom',
    name: 'Custom look',
    description: 'Your custom station colors',
    scheme,
    font,
    corners,
    vars: {
      bg,
      panel: mixHex(bg, ink, 0.06),
      panel2: mixHex(bg, ink, 0.11),
      soft: mixHex(bg, ink, 0.035),
      inputBg: mixHex(bg, ink, 0.02),
      ink,
      muted: mixHex(bg, ink, 0.62),
      line: mixHex(bg, ink, 0.22),
      accent,
      accentInk,
      radius: CORNER_RADII[corners],
      font: FONT_STACKS[font],
      scheme
    }
  };
}

export function listStationThemes() {
  return STATION_THEMES.map((theme) => ({ ...theme, vars: { ...theme.vars } }));
}
