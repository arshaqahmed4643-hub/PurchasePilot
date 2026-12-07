import { fetchAccountData } from './account-session.js';
import { DEFAULT_SETTINGS } from './model.js';

export function prefersReducedMotion() {
  return document.documentElement.dataset.motion === 'reduce' || matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function setupSettings(onSave) {
  const navigation = document.querySelector('.settings-tabs');
  const tabs = [...document.querySelectorAll('.settings-tabs [role="tab"]')];
  const compact = matchMedia('(max-width: 850px)');
  const updateOrientation = () => navigation.setAttribute('aria-orientation', compact.matches ? 'horizontal' : 'vertical');
  updateOrientation();
  compact.addEventListener('change', updateOrientation);
  const forms = [...document.querySelectorAll('[data-preferences]')];
  const preferenceFields = form => [...form.elements].filter(field => Object.hasOwn(DEFAULT_SETTINGS, field.name));
  const saveControls = forms.flatMap(form => [...form.querySelectorAll('button')]);
  let values = DEFAULT_SETTINGS;
  let saving = false;

  function selectTab(selected) {
    for (const tab of tabs) {
      const active = tab === selected;
      tab.setAttribute('aria-selected', String(active));
      tab.tabIndex = active ? 0 : -1;
      document.getElementById(tab.getAttribute('aria-controls')).hidden = !active;
    }
  }

  for (const [index, tab] of tabs.entries()) {
    tab.addEventListener('click', () => selectTab(tab));
    tab.addEventListener('keydown', event => {
      let next;
      switch (event.key) {
        case compact.matches ? 'ArrowRight' : 'ArrowDown': next = (index + 1) % tabs.length; break;
        case compact.matches ? 'ArrowLeft' : 'ArrowUp': next = (index + tabs.length - 1) % tabs.length; break;
        case 'Home': next = 0; break;
        case 'End': next = tabs.length - 1; break;
        default: return;
      }
      event.preventDefault();
      selectTab(tabs[next]);
      tabs[next].focus();
    });
  }

  function apply(saved, fields) {
    values = { ...DEFAULT_SETTINGS, ...saved };
    const { textSize, contrast, motion, strongFocus } = values;
    Object.assign(document.documentElement.dataset, { textSize, contrast, motion, strongFocus });
    for (const field of fields) {
      if (field.type === 'checkbox') field.checked = values[field.name];
      else field.value = values[field.name];
    }
  }

  async function save(form, changes, successMessage) {
    if (saving) return;
    saving = true;
    const feedback = form.querySelector('.preferences-status');
    const focused = document.activeElement;
    const fields = preferenceFields(form);
    for (const control of saveControls) control.disabled = true;
    for (const field of fields) field.disabled = true;
    feedback.textContent = 'Saving preferences…';
    try {
      const response = await fetchAccountData('/api/settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(changes),
      });
      if (!response.ok) throw new Error('Settings could not be saved.');
      const previous = values;
      apply(await response.json(), fields);
      onSave(previous, values);
      feedback.textContent = successMessage;
    } catch {
      feedback.textContent = 'Could not save preferences. Try again.';
    } finally {
      saving = false;
      for (const control of saveControls) control.disabled = false;
      for (const field of fields) field.disabled = false;
      if (!form.closest('[hidden]') && form.contains(focused) && document.activeElement === document.body) {
        focused.focus({ preventScroll: true });
      }
    }
  }

  for (const form of forms) {
    form.addEventListener('submit', event => {
      event.preventDefault();
      const changes = {};
      for (const field of preferenceFields(form)) {
        const value = field.type === 'checkbox' ? field.checked : field.value;
        if (value !== values[field.name]) changes[field.name] = value;
      }
      if (Object.keys(changes).length) void save(form, changes, 'Preferences saved.');
      else form.querySelector('.preferences-status').textContent = 'Preferences are up to date.';
    });
    form.querySelector('[data-reset-preferences]').addEventListener('click', () => {
      const defaults = Object.fromEntries(preferenceFields(form).map(field => [field.name, DEFAULT_SETTINGS[field.name]]));
      void save(form, defaults, 'Defaults restored for this section.');
    });
  }

  return {
    get values() { return values; },
    async load() {
      const fields = forms.flatMap(preferenceFields);
      apply(DEFAULT_SETTINGS, fields);
      try {
        const response = await fetchAccountData('/api/settings');
        if (!response.ok) throw new Error('Settings unavailable');
        apply(await response.json(), fields);
      } catch {
        for (const form of forms) form.querySelector('.preferences-status').textContent = 'Could not load preferences. Default settings are in use.';
      }
    },
  };
}
