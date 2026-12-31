// The original two-tone palette remains the fallback when no tint is selected.
(() => {
  const root = document.documentElement;
  const picker = document.getElementById('themeColor');
  const presets = document.querySelectorAll('[data-tint]');
  const status = document.getElementById('themeStatus');
  const value = document.getElementById('themeValue');

  function apply(color) {
    const tint = /^#[0-9a-f]{6}$/i.test(color) ? color.toLowerCase() : '';
    root.style.setProperty('--tint', tint);
    root.toggleAttribute('data-themed', Boolean(tint));
    picker.value = tint || '#739fff';
    value.textContent = tint ? tint.toUpperCase() : 'Default';
    for (const button of presets) button.setAttribute('aria-pressed', button.dataset.tint === tint);
  }

  async function save(color) {
    apply(color);
    status.textContent = '';
    try {
      await chrome.storage.local.set({ themeColor: color });
    } catch {
      status.textContent = 'Could not save this color. Try again.';
    }
  }

  for (const button of presets) {
    button.style.setProperty('--swatch', button.dataset.tint);
    button.onclick = () => save(button.dataset.tint);
  }
  const dialog = document.getElementById('colorDialog');
  const hex = document.getElementById('colorHex');
  const sliders = [...dialog.querySelectorAll('input[type=range]')];
  const sample = document.getElementById('sampleColor');
  let previous;

  function updateControls(color, editingHex = false) {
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
    apply(color);
  }

  picker.onclick = () => {
    previous = root.style.getPropertyValue('--tint');
    updateControls(picker.value);
    dialog.showModal();
    hex.select();
  };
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
  document.getElementById('cancelColor').onclick = () => { apply(previous); dialog.close(); };
  dialog.oncancel = () => apply(previous);
  dialog.querySelector('form').onsubmit = () => save(picker.value);
  document.getElementById('resetTheme').onclick = () => save('');
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.themeColor) apply(changes.themeColor.newValue);
  });
  chrome.storage.local.get('themeColor').then(({ themeColor }) => apply(themeColor));
})();
