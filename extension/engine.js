// Injected into the job page. Reads the form, then types answers in. It never clicks a submit button.
globalThis.jobFill ??= (() => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const text = (el) => (el?.innerText ?? el?.textContent ?? '').replace(/\s+/g, ' ').trim();
  const norm = (s) =>
    String(s ?? '').normalize('NFKC').replace(/[✱*]/g, '').replace(/[^\p{L}\p{N}+#]+/gu, ' ').trim().toLowerCase();
  const shown = (el) => !!el && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
  async function until(fn, ms = 3000) {
    for (const end = Date.now() + ms; ; await wait(50)) {
      const v = fn();
      if (v || Date.now() > end) return v;
    }
  }

  // question: the wrapper holding one question; title: its text. Everything else is shared.
  const SITES = [
    { host: /(^|\.)greenhouse\.io$/, root: '#application-form, form', question: '.field-wrapper, .phone-input__country, .phone-input__phone', title: '.upload-label, label' },
    { host: /(^|\.)lever\.co$/, root: '#application-form', question: '.application-question', title: '.application-label' },
    { host: /(^|\.)ashbyhq\.com$/, root: '#form', question: '[data-field-path]', title: '.ashby-application-form-question-title' },
  ];
  const site = SITES.find((s) => s.host.test(location.hostname)) ?? {};

  const byIds = (el, attr) =>
    (el.getAttribute(attr) ?? '').split(/\s+/).filter(Boolean).map((id) => text(el.getRootNode().getElementById?.(id))).filter(Boolean).join(' ');
  const ownLabel = (el) =>
    byIds(el, 'aria-labelledby') || el.getAttribute('aria-label') || [...(el.labels ?? [])].map(text).filter(Boolean).join(' ');

  function groupLabel(els) {
    const box = els[0].closest('fieldset, [role=radiogroup], [role=group]');
    const named = box && (byIds(box, 'aria-labelledby') || box.getAttribute('aria-label') || text(box.querySelector('legend')));
    if (named) return named;
    // Otherwise the nearest text before the control.
    let box2 = els[0].parentElement;
    while (box2 && !els.every((e) => box2.contains(e))) box2 = box2.parentElement;
    for (let i = 0; box2 && i < 3; i++, box2 = box2.parentElement) {
      const before = [...box2.children].filter((c) => c.compareDocumentPosition(els[0]) & Node.DOCUMENT_POSITION_FOLLOWING && !c.contains(els[0]));
      const t = before.reverse().find((c) => !c.matches('input,select,textarea') && !c.querySelector('input,select,textarea') && text(c));
      if (t) return text(t);
    }
    return '';
  }

  function labelOf(els) {
    const el = els[0];
    // A tick box labelled "Yes" only makes sense with the question above it.
    const legend = /^(radio|checkbox)$/.test(el.type) && text(el.closest('fieldset')?.querySelector('legend'));
    if (legend) return legend;
    const q = site.question && el.closest(site.question);
    const title = q && text(q.querySelector(site.title));
    if (title) return title;
    const button = el.type === 'file' && /^(attach|upload|browse|choose|select|add)?( a| your)?( files?)?$/.test(norm(ownLabel(el)));
    if (els.length > 1 || el.type === 'radio' || button) return groupLabel(els) || ownLabel(el);
    return ownLabel(el) || el.getAttribute('placeholder') || '';
  }

  const isCombo = (el) => el.getAttribute('role') === 'combobox' || el.getAttribute('aria-haspopup') === 'listbox';
  // Only this control's own menu. Pages can hold other, hidden option lists.
  function menuOptions(el) {
    const list = el.getRootNode().getElementById?.(el.getAttribute('aria-controls') || el.getAttribute('aria-owns') || '');
    const scope = list ?? el.closest('.select-shell, .select__container');
    return [...(scope?.querySelectorAll('[role=option]') ?? [])].filter(shown);
  }
  const click = (el) => {
    for (const t of ['mousedown', 'mouseup']) el.dispatchEvent(new MouseEvent(t, { bubbles: true, cancelable: true, button: 0 }));
    el.click();
  };
  // While the side panel has focus the page gets no focus events, so send them.
  const focusOn = (el) => {
    el.focus({ preventScroll: true });
    if (!document.hasFocus()) el.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
  };
  const leave = (el) => {
    el.blur();
    if (!document.hasFocus()) el.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
  };
  async function openMenu(el) {
    focusOn(el);
    if (el.getAttribute('aria-expanded') !== 'true') click(el.closest('.select__control') ?? el);
    await until(() => menuOptions(el).length, 700);
    return menuOptions(el);
  }
  async function closeMenu(el) {
    if (el.getAttribute('aria-expanded') === 'true') click(el.closest('.select__control') ?? el);
    leave(el);
    await wait(30);
  }
  const comboValue = (el) =>
    text(el.closest('.select__control')?.querySelector('.select__single-value, .select__multi-value')) || el.value || '';

  function setValue(el, value) {
    // React ignores el.value = x, so call the browser's own setter.
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement : el instanceof HTMLSelectElement ? HTMLSelectElement : HTMLInputElement;
    Object.getOwnPropertyDescriptor(proto.prototype, 'value').set.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }

  let fields = [];
  const uploaded = new Map(); // Sites often empty the input after taking a file; do not send it twice.

  async function scan() {
    fields = [];
    const root = (site.root && document.querySelector(site.root)) || document.body;
    const groups = new Map();
    for (const el of root.querySelectorAll('input, textarea, select, [class*=input-yesno]')) {
      if (el.disabled || el.readOnly || el.getAttribute('aria-hidden') === 'true') continue;
      const yesno = el.matches('div');
      if (!yesno && el.closest('[class*=input-yesno]')) continue;
      const t = yesno ? 'yesno' : el.type;
      if (['hidden', 'password', 'submit', 'button', 'reset', 'image', 'search'].includes(t)) continue;
      if (/captcha|turnstile/i.test(`${el.name} ${el.id}`)) continue;
      // Every real upload belongs to a question; loose ones are the site's own "autofill from CV" box.
      if (t === 'file' && site.question && !el.closest(site.question)) continue;
      // Upload inputs are normally invisible, but the form around them must not be.
      if (t === 'file' && !shown(el) && !shown(el.closest(site.question ?? 'form') ?? el.parentElement)) continue;
      const choice = t === 'radio' || t === 'checkbox';
      if (t !== 'file' && !shown(el) && !(choice && shown(el.parentElement))) continue;
      const wrapper = el.closest(site.question ?? 'fieldset, [role=group]');
      const k = choice ? (t === 'checkbox' && wrapper) || (el.name && `${t}:${el.name}`) || el : el;
      groups.has(k) ? groups.get(k).push(el) : groups.set(k, [el]);
    }
    for (const els of groups.values()) {
      const el = els[0];
      const type = el.matches('div') ? 'yesno' : el.tagName === 'SELECT' ? 'select' : isCombo(el) ? 'combo' : el.tagName === 'TEXTAREA' ? 'textarea' : el.type;
      const label = labelOf(els);
      const f = { els, type, label, help: byIds(el, 'aria-describedby').slice(0, 600), options: [], multiple: type === 'checkbox' || !!el.multiple };
      const q = site.question && el.closest(site.question);
      f.required = els.some((e) => e.required || e.getAttribute('aria-required') === 'true') || /[*✱]\s*$/.test(label) || !!q?.querySelector('.required, [class*=_required_]');
      if (q) f.help ||= text(q.querySelector('[id$=-description], [class*=question-description]')).slice(0, 600);
      if (type === 'select') {
        f.choices = [...el.options].filter((o) => o.value && !o.disabled).map((o) => [text(o) || o.label, o]);
        f.current = el.value && el.selectedIndex > 0 ? text(el.selectedOptions[0]) : '';
      } else if (type === 'yesno') {
        f.choices = [...el.querySelectorAll('button[data-option]')].map((b) => [text(b), b]);
        f.current = text(el.querySelector('[aria-pressed=true]'));
      } else if (type === 'radio' || type === 'checkbox') {
        f.choices = els.map((e) => [[...(e.labels ?? [])].map(text).join(' ') || e.getAttribute('aria-label') || e.value, e]);
        f.current = f.choices.filter(([, e]) => e.checked).map(([t]) => t).join(', ');
      } else if (type === 'combo') {
        f.current = comboValue(el);
        if (!f.current) {
          f.options = (await openMenu(el)).map(text);
          await closeMenu(el);
        }
      } else if (type === 'file') f.current = el.files.length ? el.files[0].name : text(document.body).includes(uploaded.get(label)) ? uploaded.get(label) : '';
      else f.current = el.value;
      if (f.choices) f.options = f.choices.map(([t]) => t);
      fields.push(f);
    }
    return fields.map(({ els, choices, ...f }, id) => ({ id, ...f }));
  }

  // shortcut: knows UK and US spellings only, add others when a site uses codes for them.
  const COUNTRY = { gbr: 'united kingdom', gb: 'united kingdom', uk: 'united kingdom', usa: 'united states', us: 'united states' };
  const country = (s) => COUNTRY[norm(s)] ?? norm(s);
  function pick(options, wanted) {
    const w = norm(wanted);
    const bare = (o) => norm(text(o).replace(/\s*\(?\+\d+\)?$/, '')); // "United Kingdom+44"
    const parts = (s) => s.split(',');
    const place = (s) => `${norm(parts(s)[0])}|${country(parts(s).at(-1))}`;
    return (
      options.find((o) => norm(text(o)) === w || bare(o) === w) ??
      (wanted.includes(',') ? options.find((o) => place(text(o)) === place(wanted)) : undefined)
    );
  }

  async function fillCombo(el, value) {
    let option = pick(await openMenu(el), value);
    if (!option) {
      // Try the city, then the country alone: some "Location" boxes only list countries.
      for (const v of new Set([value, value.split(',').at(-1).trim()])) {
        setValue(el, v.split(',')[0]);
        option = await until(() => pick(menuOptions(el), v), 4000);
        if (option) break;
      }
    }
    if (option) {
      click(option);
      if (await until(() => comboValue(el) && !menuOptions(el).length, 1500)) return leave(el), true;
    }
    setValue(el, '');
    await closeMenu(el);
    return false;
  }

  // Lever only accepts a location chosen from its list; plain typing looks filled but is not.
  async function fillLeverLocation(el, value) {
    const hidden = document.querySelector('#selected-location');
    focusOn(el);
    setValue(el, value.split(',')[0]);
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }));
    const option = await until(() => pick([...document.querySelectorAll('.dropdown-results > div')].filter(shown), value), 6000);
    if (option) click(option);
    if (option && (await until(() => hidden.value, 1500))) return true;
    setValue(el, '');
    leave(el);
    return false;
  }

  async function fillOne(f, values, cv) {
    const el = f.els[0];
    if (!f.els.every((e) => e.isConnected)) return null; // the page replaced it: read the form again
    if (f.type === 'file') {
      const bytes = Uint8Array.from(atob(cv.base64), (c) => c.charCodeAt(0));
      const dt = new DataTransfer();
      dt.items.add(new File([bytes], cv.name, { type: 'application/pdf' }));
      el.files = dt.files;
      uploaded.set(f.label, cv.name);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      // Lever reads the CV and fills boxes itself. Let it finish so it cannot overwrite ours.
      if (el.id === 'resume-upload-input')
        await until(() => [...document.querySelectorAll('.resume-upload-success, .resume-upload-failure')].some(shown), 15000);
      // Some sites clear the input after taking the file, then show its name.
      return !!(await until(() => el.files?.length || text(document.body).includes(cv.name), 2000));
    }
    if (f.type === 'combo') return fillCombo(el, values[0]);
    if (el.id === 'location-input' && document.querySelector('#selected-location')) return fillLeverLocation(el, values[0]);
    if (f.choices) {
      const chosen = values.map((v) => f.choices.find(([t]) => norm(t) === norm(v))?.[1]);
      if (!chosen.length || chosen.includes(undefined)) return false;
      if (f.type === 'select') {
        setValue(el, chosen[0].value);
        await wait(50);
        return el.value === chosen[0].value;
      }
      for (const c of chosen) if (!c.checked) c.click();
      await wait(80);
      return chosen.every((c) => (f.type === 'yesno' ? c.getAttribute('aria-pressed') === 'true' : c.checked));
    }
    focusOn(el);
    setValue(el, values[0]);
    leave(el);
    await wait(30);
    // Phone boxes reformat, so compare the digits.
    return el.value === values[0] || (el.type === 'tel' && el.value.replace(/\D/g, '').length > 5);
  }

  async function fill(answers, cv) {
    const done = {};
    for (const { id, values } of answers) {
      try {
        done[id] = await fillOne(fields[id], values, cv);
      } catch (e) {
        console.warn('[Job Autofill]', fields[id]?.label, e);
        done[id] = false;
      }
    }
    return done;
  }

  function focus(id) {
    const el = fields[id]?.els[0];
    (shown(el) ? el : el?.parentElement)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    el?.focus({ preventScroll: true });
  }

  /** The advert. Lever and Ashby keep it on the page above the form. */
  async function jobText() {
    const parent = location.pathname.match(/^(.*)\/(apply|application)\/?$/)?.[1];
    if (parent) {
      try {
        const doc = new DOMParser().parseFromString(await (await fetch(parent)).text(), 'text/html');
        const ld = [...doc.querySelectorAll('script[type="application/ld+json"]')].map((s) => JSON.parse(s.textContent)).find((j) => j.description);
        if (ld) return `${ld.title}\n${new DOMParser().parseFromString(ld.description, 'text/html').body.textContent}`.slice(0, 30000);
      } catch (e) {
        console.warn('[Job Autofill] could not read the advert page', e);
      }
    }
    return document.body.innerText.slice(0, 30000);
  }

  return { known: !!site.host, scan, fill, focus, jobText };
})();
