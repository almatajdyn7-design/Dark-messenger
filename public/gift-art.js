'use strict';
// Drawings of gifts. They are generated from a few numbers (shape, hue, rolled attributes), so every item
// is drawn from data that the server owns and no image files are needed. Original artwork, no third-party material.
(function () {
  const DM = window.DM;
  let uid = 0;
  const num = (v, d) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
  // small stable number from a text, used to vary the decoration per model
  const hash = (s) => { let x = 7; for (const c of String(s || '')) x = (x * 31 + c.charCodeAt(0)) >>> 0; return x; };

  const SHAPES = {
    bolt: (c) => `<path d="M66 12 30 66h26l-8 42 42-60H64z" fill="${c.fill}" stroke="${c.main}" stroke-width="3" stroke-linejoin="round"/>`,
    screen: (c) => `<rect x="22" y="28" width="76" height="52" rx="6" fill="#031008" stroke="${c.main}" stroke-width="3"/><path d="M32 42h30M32 52h46M32 62h22" stroke="${c.main}" stroke-width="4" stroke-linecap="round"/><path d="M60 80v14M42 96h36" stroke="${c.main}" stroke-width="4" stroke-linecap="round"/>`,
    chip: (c) => `<rect x="34" y="34" width="52" height="52" rx="7" fill="#031008" stroke="${c.main}" stroke-width="3"/><rect x="48" y="48" width="24" height="24" rx="3" fill="${c.fill}"/><path d="M44 26v8M60 26v8M76 26v8M44 86v8M60 86v8M76 86v8M26 44h8M26 60h8M26 76h8M86 44h8M86 60h8M86 76h8" stroke="${c.main}" stroke-width="3" stroke-linecap="round"/>`,
    shield: (c) => `<path d="M60 14 98 28v30c0 24-16 40-38 48C38 98 22 82 22 58V28z" fill="#031008" stroke="${c.main}" stroke-width="3.5" stroke-linejoin="round"/><path d="M42 58l12 12 24-26" fill="none" stroke="${c.main}" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/>`,
    core: (c) => `<path d="M60 12 98 34v44L60 100 22 78V34z" fill="#031008" stroke="${c.main}" stroke-width="3.5" stroke-linejoin="round"/><rect x="46" y="46" width="28" height="28" rx="4" fill="${c.fill}"/><circle cx="60" cy="60" r="38" fill="none" stroke="${c.main}" stroke-width="1.5" stroke-dasharray="4 5" opacity=".7"/>`,
    crown: (c) => `<path d="M22 84 16 38l26 22 18-34 18 34 26-22-6 46z" fill="#031008" stroke="${c.main}" stroke-width="3.5" stroke-linejoin="round"/><path d="M24 96h72" stroke="${c.main}" stroke-width="5" stroke-linecap="round"/><circle cx="60" cy="62" r="6" fill="${c.fill}"/>`,
    orb: (c) => `<circle cx="60" cy="60" r="30" fill="#031008" stroke="${c.main}" stroke-width="3.5"/><circle cx="60" cy="60" r="14" fill="${c.fill}"/><ellipse cx="60" cy="60" rx="46" ry="14" fill="none" stroke="${c.main}" stroke-width="2.5" transform="rotate(-24 60 60)"/>`,
    cube: (c) => `<path d="M60 16 98 38v44L60 104 22 82V38z" fill="#031008" stroke="${c.main}" stroke-width="3.5" stroke-linejoin="round"/><path d="M22 38 60 60 98 38M60 60v44" fill="none" stroke="${c.main}" stroke-width="3"/>`
  };
  // pattern symbols (upgraded items): tiny marks repeated over the backdrop
  const MARKS = {
    'Гекс': 'M0-5 4.3-2.5v5L0 5-4.3 2.5v-5z', 'Глаз': 'M-5 0Q0-5 5 0Q0 5-5 0zM0-1.2a1.2 1.2 0 1 0 .01 0', 'Молния': 'M1-5-3 1h3l-1 4 4-6H1z',
    'Кольцо': 'M0-4a4 4 0 1 0 .01 0', 'Волна': 'M-5 0Q-2.5-4 0 0T5 0', 'Крест': 'M-4 0h8M0-4v8', 'Корона': 'M-5 3-5-3-2.5 0 0-4 2.5 0 5-3 5 3z'
  };

  // type: {shape, hue, name}; attrs: rolled attributes of an upgraded item or null; size in px
  DM.giftArt = function (type, attrs, size) {
    const id = 'ga' + (++uid);
    const hue = num(type && type.hue, 130);
    const up = !!attrs;
    const bgHue = up ? num(attrs.backdrop && attrs.backdrop.hue, hue) : hue;
    const main = `hsl(${hue} 100% 58%)`, fill = `hsl(${hue} 100% 52%)`;
    const shape = SHAPES[type && type.shape] ? type.shape : 'core';
    const h0 = hash(up ? attrs.model && attrs.model.name : '');
    const rings = up ? 1 + (h0 % 3) : 0;
    let deco = '';
    for (let i = 0; i < rings; i++) deco += `<ellipse cx="60" cy="60" rx="${44 + i * 6}" ry="${16 + i * 4}" fill="none" stroke="${main}" stroke-width="1.2" opacity=".55" transform="rotate(${(h0 >> i) % 180} 60 60)"/>`;
    let pattern = '';
    if (up && attrs.symbol && MARKS[attrs.symbol.name]) {
      const d = MARKS[attrs.symbol.name];
      for (let y = 0; y < 6; y++) for (let x = 0; x < 6; x++) {
        if ((x + y) % 2) continue;
        pattern += `<path d="${d}" transform="translate(${10 + x * 20} ${10 + y * 20}) scale(1.1)" fill="none" stroke="hsl(${bgHue} 90% 60%)" stroke-width="1" opacity=".22"/>`;
      }
    }
    const tier = up ? attrs.tier : '';
    const frame = { legendary: '#ffd24d', epic: '#c58bff', rare: '#59c8ff', common: '' }[tier] || '';
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120" width="${size || 96}" height="${size || 96}" role="img" aria-label="${(type && type.name ? String(type.name) : 'Подарок').replace(/[<>&"]/g, '')}">
<defs><radialGradient id="${id}b" cx="50%" cy="42%" r="75%"><stop offset="0" stop-color="hsl(${bgHue} 80% ${up ? 20 : 13}%)"/><stop offset="1" stop-color="#020604"/></radialGradient>
<filter id="${id}g" x="-40%" y="-40%" width="180%" height="180%"><feGaussianBlur stdDeviation="3.2" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter></defs>
<rect width="120" height="120" rx="14" fill="url(#${id}b)"/>${pattern}
<g filter="url(#${id}g)">${deco}${SHAPES[shape]({ main, fill })}</g>
${frame ? `<rect x="1.5" y="1.5" width="117" height="117" rx="13" fill="none" stroke="${frame}" stroke-width="2.5"/>` : `<rect x="1" y="1" width="118" height="118" rx="13.5" fill="none" stroke="hsl(${hue} 60% 25%)" stroke-width="1.5"/>`}
</svg>`;
    const span = document.createElement('span');
    span.className = 'gart' + (tier ? ' t-' + tier : '');
    span.innerHTML = svg;     // the string only contains numbers and fixed drawings; names never go into it unescaped
    return span;
  };
})();
