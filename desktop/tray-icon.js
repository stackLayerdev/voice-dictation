const { nativeImage } = require('electron');

const WAVE = [10, 16, 22, 28, 22, 16];

function svgIcon(kind, frame = 0) {
  let inner = '';
  if (kind === 'idle') {
    inner =
      '<circle cx="18" cy="20" r="3.5" fill="#9ca3af"/>' +
      '<circle cx="32" cy="20" r="3.5" fill="#9ca3af"/>' +
      '<circle cx="46" cy="20" r="3.5" fill="#9ca3af"/>';
  } else if (kind === 'listening') {
    const h0 = WAVE[frame % WAVE.length];
    const h1 = WAVE[(frame + 1) % WAVE.length];
    const h2 = WAVE[(frame + 2) % WAVE.length];
    inner =
      `<rect x="20" y="${32 - h0 / 2}" width="6" height="${h0}" rx="3" fill="#7dd3fc"/>` +
      `<rect x="32" y="${32 - h1 / 2}" width="6" height="${h1}" rx="3" fill="#7dd3fc"/>` +
      `<rect x="44" y="${32 - h2 / 2}" width="6" height="${h2}" rx="3" fill="#7dd3fc"/>`;
  } else if (kind === 'processing') {
    const angle = (frame * 45) * Math.PI / 180;
    const cx = 32 + Math.cos(angle) * 9;
    const cy = 32 + Math.sin(angle) * 9;
    inner = `<circle cx="${cx}" cy="${cy}" r="4" fill="#f472b6"/>`;
  } else if (kind === 'done') {
    inner = '<path d="M20 32l7 7 15-15" stroke="#22c55e" stroke-width="4" fill="none" stroke-linecap="round" stroke-linejoin="round"/>';
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#101828"/>${inner}</svg>`;
  return nativeImage.createFromDataURL('data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64'));
}

module.exports = { svgIcon };
