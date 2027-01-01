// Runs the planets on the home page and on the project pages.
// document$ is the theme's signal that a page has loaded, also when you click between pages.
document$.subscribe(function () {
  const big = document.querySelector('.big');
  const small = document.getElementById('small');
  if (!big) return;

  // Copy part of the planets drawing into its own picture
  const crop = (box, ids) => {
    const svg = big.cloneNode(false);
    svg.removeAttribute('class');
    svg.setAttribute('viewBox', box);
    ids.forEach(id => {
      const el = document.getElementById(id);
      const copy = (el.closest('a') || el).cloneNode(true);
      [copy, ...copy.querySelectorAll('[id]')].forEach(n => n.removeAttribute('id'));
      svg.append(copy);
    });
    return svg;
  };

  // The planets are drawn at different sizes, so set each title to come out the same size on screen
  const title = (el, size) => el.querySelectorAll('text.nm').forEach(t => {
    t.style.fontSize = size * (t.getAttribute('font-size') < 27 ? 0.74 : 1) + 'px';
  });

  // Phones: the same drawings, stacked
  if (small && !small.children.length) small.append(crop('10 330 820 555', ['pa']), crop('860 80 540 810', ['bub', 'pb']), crop('150 490 760 440', ['pc', 'pd']));
  if (small) [...small.children].forEach(svg => title(svg, svg.viewBox.baseVal.width * 0.043));

  // Computers: spread the planets out so they fill the whole width of the window
  const hero = big.closest('.hero');
  if (hero) {
    const H = 940;
    const wide = 1900; // narrower than this, the planets keep their original arrangement
    // from: where each one is drawn. to: where it goes on a wide screen (x is out of 2200), and how much bigger
    const spots = {
      pa: { from: [350, 330], to: [466, 440], size: 1.2 },
      pc: { from: [300, 722], to: [935, 655], size: 1.2 },
      pd: { from: [672, 640], to: [1395, 350], size: 1.15 },
      pb: { from: [1100, 622], to: [1830, 622], size: 1 },
      bub: { from: [1100, 622], to: [1830, 622], size: 1 }
    };
    // The piece of the drawing that holds each planet
    const outer = el => { while (el.parentNode !== big) el = el.parentNode; return el; };
    const pieces = Object.entries(spots).map(([id, s]) => {
      const el = outer(document.getElementById(id));
      return { el, base: el.getAttribute('transform') || '', ...s };
    });
    const stars = [...big.children].filter(g => g.tagName === 'g' && !pieces.some(p => p.el === g)).flatMap(g => [...g.children])
      .map(el => ({ el, base: el.getAttribute('transform') || '', x: +(el.getAttribute('cx') || (/translate\(([\d.]+)/.exec(el.getAttribute('transform')) || [0, 0])[1]) }));

    const spread = () => {
      const { width, height } = hero.getBoundingClientRect();
      const W = Math.max(1440, H * width / height);
      big.setAttribute('viewBox', `0 0 ${W} ${H}`);
      pieces.forEach(({ el, base, from: [x, y], to, size }) => {
        const go = W >= wide ? [to[0] * W / 2200, to[1], size] : [x * W / 1440, y, 1];
        el.setAttribute('transform', `translate(${go[0]} ${go[1]}) scale(${go[2]}) translate(${-x} ${-y}) ${base}`);
        const drawn = +(/scale\(([\d.]+)/.exec(base) || [0, 1])[1];
        title(el, (W >= wide ? 29 : 26) / (drawn * go[2]));
      });
      // One dot moves up on wide screens, out of the snail's way
      stars.forEach(({ el, base, x }) => el.setAttribute('transform', `translate(${x * (W / 1440 - 1)} ${x === 960 && W >= wide ? -170 : 0}) ${base}`));
    };
    spread();
    new ResizeObserver(spread).observe(hero);

    // Each time a star has faded out, it comes back in a different open patch of sky
    const sky = stars.filter(s => s.el.querySelector('.star'));
    const hop = star => {
      const at = big.getScreenCTM();
      const W = big.viewBox.baseVal.width;
      if (!at || !big.getBoundingClientRect().width) return; // phones hide this drawing
      const taken = pieces.map(p => p.el.getBoundingClientRect());
      const others = stars.filter(s => s !== star).map(s => s.el.getBoundingClientRect());
      const gap = 24;
      for (let i = 0; i < 80; i++) {
        const x = 40 + Math.random() * (W - 80), y = 40 + Math.random() * (H - 80);
        const left = at.a * x + at.e, top = at.d * y + at.f;
        if (taken.some(r => left > r.left - gap && left < r.right + gap && top > r.top - gap && top < r.bottom + gap)) continue;
        if (others.some(r => Math.hypot(left - r.x - r.width / 2, top - r.y - r.height / 2) < 90)) continue;
        star.el.setAttribute('transform', `translate(${x} ${y})`);
        return;
      }
    };
    sky.forEach(star => star.el.firstElementChild.addEventListener('animationiteration', () => hop(star)));
  }

  // Project pages: show that project's planet
  const parts = { azure: ['pa', '70 330 780 515'], git: ['pb', '870 215 420 650'], green: ['pc', '165 560 370 290'], pink: ['pd', '525 520 360 260'] };
  document.querySelectorAll('.globe').forEach(g => {
    const part = parts[g.dataset.planet];
    if (!part || g.children.length) return;
    const svg = crop(part[1], [part[0]]);
    svg.querySelectorAll('a, [tabindex]').forEach(e => ['href', 'tabindex', 'role'].forEach(a => e.removeAttribute(a)));
    g.append(svg);
  });

  // Click the alien to change what it says
  const lines = ['Wah gwan everyone!', 'One thing at a time.', 'Pick a planet!'];
  let n = 0;
  const talk = p => {
    n = (n + 1) % lines.length;
    document.querySelectorAll('.line').forEach(t => { t.textContent = lines[n]; });
    p.classList.remove('hi');
    void p.getBoundingClientRect();
    p.classList.add('hi');
  };
  document.querySelectorAll('.hero .pal').forEach(p => {
    p.onclick = () => talk(p);
    p.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); talk(p); } };
  });

  // Press the record: the YouTube player takes its place
  const record = document.querySelector('.vid');
  if (record) record.onclick = () => {
    const f = document.createElement('iframe');
    f.src = 'https://www.youtube-nocookie.com/embed/' + record.dataset.song + '?autoplay=1&start=' + (record.dataset.start || 0);
    f.title = 'YouTube video player';
    f.allow = 'autoplay; encrypted-media; picture-in-picture';
    f.referrerPolicy = 'strict-origin-when-cross-origin';
    f.allowFullscreen = true;
    record.replaceWith(f);
  };
});
