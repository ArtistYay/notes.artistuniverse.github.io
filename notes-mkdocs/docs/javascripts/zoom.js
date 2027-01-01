// Click an image in a write-up to open it big. Click it again to zoom in, and once more to zoom back out.
// Close it with Esc, the X, or a click outside the image. Works for every image added with ![...](...).
document$.subscribe(function () {
  const images = [...document.querySelectorAll('.md-content img')].filter(img => !img.closest('a, button'));
  if (!images.length || !window.HTMLDialogElement) return;

  const make = (tag, cls, label) => {
    const el = document.createElement(tag);
    el.className = cls;
    if (tag === 'button') { el.type = 'button'; el.setAttribute('aria-label', label); }
    return el;
  };

  const box = make('dialog', 'zoom');
  box.setAttribute('aria-label', 'Larger image');
  const close = make('button', 'zoom-x', 'Close');
  close.textContent = '\u00d7';
  const pane = make('div', 'zoom-pane');
  const pic = make('button', 'zoom-pic', 'Zoom in');
  const photo = document.createElement('img');
  pic.append(photo);
  pane.append(pic);
  box.append(close, pane);
  document.body.append(box);

  const setZoom = on => {
    box.classList.toggle('in', on);
    pic.setAttribute('aria-label', on ? 'Zoom out' : 'Zoom in');
  };

  // As big as the window allows, without cutting anything off
  const fit = () => {
    const room = Math.min(innerWidth * 0.94 / photo.naturalWidth, innerHeight * 0.88 / photo.naturalHeight);
    box.style.setProperty('--fit', Math.round(photo.naturalWidth * Math.min(room, 2)) + 'px');
  };
  photo.onload = fit;
  addEventListener('resize', () => { if (box.open) fit(); });

  images.forEach(img => {
    const open = make('button', 'zoom-open', 'Open larger image' + (img.alt ? ': ' + img.alt : ''));
    img.replaceWith(open);
    open.append(img);
    open.onclick = () => {
      setZoom(false);
      photo.alt = img.alt;
      photo.src = img.currentSrc || img.src;
      if (photo.complete && photo.naturalWidth) fit();
      box.showModal();
      pic.focus();
    };
  });

  pic.onclick = e => {
    // Keep the spot that was clicked in view (the keyboard has no spot, so use the middle)
    const r = photo.getBoundingClientRect();
    const x = e.detail ? (e.clientX - r.left) / r.width : 0.5;
    const y = e.detail ? (e.clientY - r.top) / r.height : 0.5;
    setZoom(!box.classList.contains('in'));
    pane.scrollTo(photo.offsetWidth * x - pane.clientWidth / 2, photo.offsetHeight * y - pane.clientHeight / 2);
  };
  close.onclick = () => box.close();
  pane.onclick = e => { if (e.target === pane) box.close(); };
});
