// Liquid glass: bends what passes under the rim of every [data-lens] element. The value is its corner radius.
const defs = document.getElementById('lenses');
const glasses = [...document.querySelectorAll('[data-lens]')];

// The filter reads a picture whose red and green say how far each pixel moves sideways and down.
function lens(el) {
  const w = el.offsetWidth;
  const h = el.offsetHeight;
  if (!w || !h) return;
  const r = Number(el.dataset.lens);
  const rim = Math.min(20, r);
  const canvas = Object.assign(document.createElement('canvas'), { width: w, height: h });
  const g = canvas.getContext('2d');
  const img = g.createImageData(w, h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const px = x + 0.5 - w / 2;
    const py = y + 0.5 - h / 2;
    const qx = Math.abs(px) - (w / 2 - r);
    const qy = Math.abs(py) - (h / 2 - r);
    const corner = Math.hypot(Math.max(qx, 0), Math.max(qy, 0));
    const depth = r - corner - Math.min(Math.max(qx, qy), 0);
    const bend = Math.max(0, 1 - depth / rim) ** 2;
    const nx = corner ? Math.max(qx, 0) / corner : Number(qx > qy);
    const ny = corner ? Math.max(qy, 0) / corner : Number(qy >= qx);
    img.data.set([128 - Math.sign(px) * nx * bend * 127, 128 - Math.sign(py) * ny * bend * 127, 128, 255], (y * w + x) * 4);
  }
  g.putImageData(img, 0, 0);
  const id = `lens${glasses.indexOf(el)}`;
  document.getElementById(id)?.remove();
  defs.insertAdjacentHTML('beforeend', `<filter id="${id}" x="0" y="0" width="${w}" height="${h}" filterUnits="userSpaceOnUse" color-interpolation-filters="sRGB"><feImage href="${canvas.toDataURL()}" x="0" y="0" width="${w}" height="${h}" result="map"/><feDisplacementMap in="SourceGraphic" in2="map" scale="56" xChannelSelector="R" yChannelSelector="G"/></filter>`);
  el.style.backdropFilter = `blur(6px) url(#${id}) saturate(1.7)`;
}

const dock = document.getElementById('dock');
const resized = new ResizeObserver((entries) => {
  for (const { target } of entries) lens(target);
  // The list must scroll clear of the bar, however long its message is.
  document.documentElement.style.setProperty('--dock', `${dock.offsetHeight}px`);
});
for (const el of glasses) resized.observe(el);
