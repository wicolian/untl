'use strict';

// A workspace's brand on the pages end users see: the embed frame, an app's
// own domain and its sign-in page, and a shared link. The operator sends the
// brand with the deploy; it is checked again here against the same allowlist
// and kept in the app's snapshot, so one workspace's brand only ever reaches
// that workspace's apps. Pages get CSS variables and one escaped meta tag
// written here. No brand value is written as CSS or script of its own.

const FONTS = {
  geist: 'Geist, ui-sans-serif, system-ui, sans-serif',
  system: 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
  rounded: 'ui-rounded, "SF Pro Rounded", system-ui, sans-serif',
  serif: 'ui-serif, Georgia, "Times New Roman", serif',
  mono: 'Mono, ui-monospace, "SFMono-Regular", monospace',
};
const MODES = ['light', 'dark', 'auto'];
const KNOWN = ['name', 'logo', 'accent', 'secondary', 'ink', 'surface', 'radius', 'font', 'fontNote', 'voice', 'mode', 'powered'];
const LOGO_BYTES = 48 * 1024;
const INK = '#12151b';

function channel(value) {
  const c = value / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}
function luminance(hex) {
  const part = i => parseInt(hex.slice(i, i + 2), 16);
  return 0.2126 * channel(part(1)) + 0.7152 * channel(part(3)) + 0.0722 * channel(part(5));
}
function contrast(a, b) {
  const x = luminance(a), y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}
function onAccent(accent) {
  const white = contrast(accent, '#ffffff');
  if (white >= 4.5) return '#ffffff';
  if (contrast(accent, INK) >= 4.5) return INK;
  return white >= contrast(accent, '#000000') ? '#ffffff' : '#000000';
}

function logoOf(raw) {
  const value = raw.trim();
  if (value.startsWith('data:')) {
    const match = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
    if (!match || match[2].length % 4 !== 0) return undefined;
    const bytes = Buffer.from(match[2], 'base64');
    if (bytes.length > LOGO_BYTES) return undefined;
    const kind = match[1];
    const ok = kind === 'image/png' ? bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))
      : kind === 'image/jpeg' ? bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
        : bytes.length > 12 && bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP';
    return ok ? value : undefined;
  }
  if (value.length > 500 || /[\s"'<>\\]/.test(value)) return undefined;
  let url;
  try { url = new URL(value); } catch { return undefined; }
  if (url.protocol !== 'https:' || url.username || url.password || !url.hostname.includes('.')) return undefined;
  return url.href;
}

// The canonical brand, or null when anything is outside the allowlist.
function parse(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (Object.keys(raw).some(key => !KNOWN.includes(key))) return null;
  const name = typeof raw.name === 'string' ? raw.name.trim() : '';
  // eslint-disable-next-line no-control-regex
  if (!name || [...name].length > 60 || /[\u0000-\u001f\u007f-\u009f]/.test(name)) return null;
  const accent = typeof raw.accent === 'string' && /^#[0-9a-fA-F]{6}$/.test(raw.accent.trim())
    ? raw.accent.trim().toLowerCase() : null;
  if (!accent) return null;
  const radius = raw.radius === undefined ? 12 : raw.radius;
  if (!Number.isInteger(radius) || radius < 0 || radius > 24) return null;
  const font = raw.font === undefined ? 'geist' : raw.font;
  if (typeof font !== 'string' || !Object.hasOwn(FONTS, font)) return null;
  const mode = raw.mode === undefined ? 'light' : raw.mode;
  if (!MODES.includes(mode)) return null;
  const powered = raw.powered === undefined ? true : raw.powered;
  if (typeof powered !== 'boolean') return null;
  let logo = null;
  if (typeof raw.logo === 'string' && raw.logo.trim()) {
    logo = logoOf(raw.logo);
    if (!logo) return null;
  } else if (raw.logo !== undefined && raw.logo !== null && raw.logo !== '') {
    return null;
  }
  const hex = (key, optional) => {
    const value = raw[key];
    if (value === undefined || value === null || value === '') return optional ? null : undefined;
    if (typeof value !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(value.trim())) return undefined;
    return value.trim().toLowerCase();
  };
  const secondary = hex('secondary', true);
  const ink = hex('ink', true);
  const surface = hex('surface', true);
  if (secondary === undefined || ink === undefined || surface === undefined) return null;
  const text = (key, max) => {
    const value = raw[key];
    if (value === undefined || value === null) return '';
    if (typeof value !== 'string') return undefined;
    const clean = value.trim();
    // eslint-disable-next-line no-control-regex
    if ([...clean].length > max || /[\u0000-\u001f\u007f-\u009f]/.test(clean)) return undefined;
    return clean;
  };
  const fontNote = text('fontNote', 240);
  const voice = text('voice', 400);
  if (fontNote === undefined || voice === undefined) return null;
  return { name, logo, accent, secondary, ink, surface, radius, font, fontNote, voice, mode, powered };
}

const attr = text => String(text).replace(/[&<>"']/g, c =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

function tags(raw) {
  const brand = parse(raw);
  if (!brand) return '';
  const on = onAccent(brand.accent);
  let extra = '';
  if (brand.secondary) extra += `--brand-secondary:${brand.secondary};`;
  if (brand.ink) extra += `--brand-ink:${brand.ink};--untl-text:${brand.ink};`;
  if (brand.surface) extra += `--brand-surface:${brand.surface};--untl-background:${brand.surface};--untl-surface:${brand.surface};`;
  const style = `:root:root:root{--accent:${brand.accent};--btn:${brand.accent};--on:${on};` +
    `--focus:${brand.accent};--radius:${brand.radius}px;--radius-md:${brand.radius}px;` +
    `--font-sans:${FONTS[brand.font]};--brand-accent:${brand.accent};--brand-on-accent:${on};` +
    `--brand-radius:${brand.radius}px;--untl-accent:${brand.accent};` +
    `--untl-radius:${brand.radius}px;--untl-font:${FONTS[brand.font]};${extra}}` +
    `body{font-family:var(--font-sans)}`;
  const meta = JSON.stringify({ name: brand.name, logo: brand.logo, mode: brand.mode, powered: brand.powered });
  return `<style id="untl-brand">${style}</style><meta name="untl-brand" content="${attr(meta)}">`;
}

// The "Made with Untl" footer flag the workspace plan decides. Free (Pilot)
// pages carry "1"; paid plans carry "0" and hide the footer.
const madeWithTag = show => `<meta name="untl-made-with" content="${show ? '1' : '0'}">`;

// Add the brand and, when the deploy names a plan, the footer flag to a served
// page, before `</head>`.
function inject(html, raw, madeWith) {
  const extra = tags(raw) + (typeof madeWith === 'boolean' ? madeWithTag(madeWith) : '');
  return extra && html.includes('</head>') ? html.replace('</head>', () => extra + '</head>') : html;
}

// The sign-in email's display name: the brand name with anything that could
// break the From header removed. The sending address does not change.
function fromName(raw) {
  const brand = parse(raw);
  if (!brand) return null;
  const name = brand.name.replace(/["\\<>@,;:]/g, '').trim();
  return name || null;
}

module.exports = { parse, tags, inject, madeWithTag, fromName, contrast, onAccent, FONTS };
