// The original two-tone palette remains the fallback when no tint is selected.
(() => {
  const root = document.documentElement;
  const pickers = [document.getElementById('themeColor'), document.getElementById('themeColorEnd')];
  const presets = document.querySelectorAll('[data-tint]');
  const status = document.getElementById('themeStatus');
  const defaults = ['#598fca', '#9574ed'];
  const valid = color => typeof color === 'string' && /^#[0-9a-f]{6}$/i.test(color);
  let saved = [];
  let editing = 0;

  function apply(colors) {
    root.toggleAttribute('data-themed', colors.length > 0);
    const [left, right] = colors.length ? colors : defaults;
    root.style.setProperty('--tint', left);
    root.style.setProperty('--tint-end', right);
    for (const [index, color] of [left, right].entries()) {
      pickers[index].value = color;
      pickers[index].firstElementChild.textContent = color.toUpperCase();
    }
    for (const button of presets) {
      button.setAttribute('aria-pressed', button.dataset.tint === left && button.dataset.end === right);
    }
  }

  async function save(colors) {
    apply(colors);
    status.textContent = '';
    try {
      await chrome.storage.local.set({ themeColor: colors[0] || '', themeColorEnd: colors[1] || '' });
      saved = colors;
    } catch {
      apply(saved);
      status.textContent = 'Could not save these colors. Try again.';
    }
  }

  for (const button of presets) {
    const { tint, end } = button.dataset;
    button.style.setProperty('--swatch', 'linear-gradient(120deg, ' + tint + ' 15%, ' + end + ' 85%)');
    button.onclick = () => save([tint, end]);
  }
  const dialog = document.getElementById('colorDialog');
  const hex = document.getElementById('colorHex');
  const sliders = [...dialog.querySelectorAll('input[type=range]')];
  const sample = document.getElementById('sampleColor');


  function updateControls(color, editingHex = false) {
    dialog.style.setProperty('--selected', color);
    const rgb = color.slice(1).match(/../g).map(pair => parseInt(pair, 16));
    sliders.forEach((slider, index) => {
      slider.value = rgb[index];
      slider.nextElementSibling.value = slider.value;
      const stop = n => 'rgb(' + rgb.with(index, n).join(',') + ')';
      slider.style.background = 'linear-gradient(to right, ' + stop(0) + ', ' + stop(255) + ')';
    });
    if (!editingHex) hex.value = color.toUpperCase();
  }

  function preview(color, editingHex = false) {
    updateControls(color, editingHex);
    apply(pickers.map((button, index) => index === editing ? color.toLowerCase() : button.value));
  }

  pickers.forEach((button, index) => {
    button.onclick = () => {
      editing = index;
      document.getElementById('colorTitle').textContent = index ? 'Right color' : 'Left color';
      updateControls(button.value);
      dialog.showModal();
      hex.select();
    };
  });
  hex.oninput = () => {
    if (hex.validity.valid) preview('#' + hex.value.replace('#', ''), true);
  };
  for (const slider of sliders) {
    slider.oninput = () => preview('#' + sliders.map(s => Number(s.value).toString(16).padStart(2, '0')).join(''));
  }
  if (window.EyeDropper) {
    sample.hidden = false;
    sample.onclick = async () => {
      try {
        const result = await new EyeDropper().open();
        if (dialog.open) preview(result.sRGBHex);
      } catch (error) {
        if (error.name !== 'AbortError') sample.hidden = true;
      }
    };
  }
  document.getElementById('cancelColor').onclick = () => { apply(saved); dialog.close(); };
  dialog.oncancel = () => apply(saved);
  dialog.querySelector('form').onsubmit = () => save(pickers.map(button => button.value));
  document.getElementById('resetTheme').onclick = () => save([]);

  async function load() {
    const { themeColor, themeColorEnd } = await chrome.storage.local.get(['themeColor', 'themeColorEnd']);
    // Single-color settings from earlier versions use the same tint on both sides.
    saved = valid(themeColor) ? [themeColor, valid(themeColorEnd) ? themeColorEnd : themeColor] : [];
    if (!dialog.open) apply(saved);
  }
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && (changes.themeColor || changes.themeColorEnd)) load();
  });
  apply([]);
  load();
})();
