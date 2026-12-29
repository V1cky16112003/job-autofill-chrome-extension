// Injected into the job page. Reads the form, then types answers in. It never clicks a submit button.
globalThis.jobFill ??= (() => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const text = (el) => (el?.innerText ?? el?.textContent ?? '').replace(/\s+/g, ' ').trim();
  const norm = (s) =>
    String(s ?? '').normalize('NFKC').replace(/[✱*]/g, '').replace(/[^\p{L}\p{N}+#]+/gu, ' ').trim().toLowerCase();
  const shown = (el) => !!el && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
  // A leftover of an animation, which hides nothing. Any other clip shape or mask may, so its boxes are left to the user.
  const NO_CLIP = /^(none|inset\((0(px|%)?\s*)+(round .*)?\))$/;
  // Whether a person can see this box. A page can hide boxes (see-through, off the page, cut off, tiny) to collect what Fill types.
  function seen(el, minWidth = 8) {
    if (!shown(el) || !el.checkVisibility() || innerWidth < 20 || innerHeight < 20) return false;
    let { left, top, right, bottom } = el.getBoundingClientRect();
    const html = document.documentElement;
    // The body's own scroll setting moves to the window, unless <html> has one too.
    const root = getComputedStyle(html).overflowX === 'visible' ? document.body : html;
    let opacity = 1;
    let oneSided = false; // drawn from the front only
    let turned = false;
    let fixed = false;
    let lifted = false; // absolutely placed, so a parent without a position of its own does not cut it off
    for (let p = el; p; p = p.parentElement ?? p.getRootNode().host) {
      const css = getComputedStyle(p);
      const clip = css.clip?.match(/[\d.]+(?=px)/g)?.map(Number);
      opacity *= css.opacity;
      for (const [, value] of css.filter.matchAll(/opacity\(([\d.]+)\)/g)) opacity *= value;
      if (opacity < 0.1 || !NO_CLIP.test(css.clipPath) || (css.maskImage ?? css.webkitMaskImage ?? 'none') !== 'none') return false;
      if (clip?.length === 4 && (clip[1] - clip[3] < 4 || clip[2] - clip[0] < 4)) return false;
      oneSided ||= css.backfaceVisibility === 'hidden';
      if (css.transform !== 'none' && new DOMMatrixReadOnly(css.transform).m33 < 0) turned = !turned;
      if (oneSided && (turned || css.rotate !== 'none')) return false;
      if (p !== el && !fixed && p !== root && p !== html && !(lifted && css.position === 'static')) {
        const box = p.getBoundingClientRect();
        // What a person can scroll to counts as seen, and then takes at most the size of the scrolling area.
        if (/auto|scroll/.test(css.overflowX)) {
          if (right - box.left + p.scrollLeft <= 0 && css.direction !== 'rtl') return false;
          [left, right] = [box.left, box.left + Math.min(right - left, box.width)];
        } else if (css.overflowX !== 'visible') [left, right] = [Math.max(left, box.left), Math.min(right, box.right)];
        if (/auto|scroll/.test(css.overflowY)) {
          if (bottom - box.top + p.scrollTop <= 0) return false;
          [top, bottom] = [box.top, box.top + Math.min(bottom - top, box.height)];
        } else if (css.overflowY !== 'visible') [top, bottom] = [Math.max(top, box.top), Math.min(bottom, box.bottom)];
      }
      if (css.position === 'fixed') fixed = true;
      if (css.position !== 'static') lifted = css.position === 'absolute';
    }
    if (right - left < minWidth || bottom - top < 8) return false;
    if (fixed) return right > 0 && bottom > 0 && left < innerWidth && top < innerHeight;
    const { overflowX, overflowY } = getComputedStyle(root);
    if ((/hidden|clip/.test(overflowX) && left >= innerWidth) || (/hidden|clip/.test(overflowY) && top >= innerHeight)) return false;
    const page = document.scrollingElement ?? html;
    const start = getComputedStyle(page).direction === 'rtl' ? page.clientWidth - page.scrollWidth : 0;
    return right + scrollX > start && left + scrollX < start + page.scrollWidth && bottom + scrollY > 0 && top + scrollY < page.scrollHeight;
  }
  // The whole form can sit in a hidden frame. Only a frame from the same site can be checked.
  function frameSeen() {
    let frame;
    try { frame = window.frameElement; } catch { /* another site's page */ }
    if (!frame) return true;
    const { width, height } = frame.getBoundingClientRect();
    return width >= 20 && height >= 20 && frame.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
  }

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
    { host: /(^|\.)myworkday(jobs|site)\.com$/, workday: true, root: '[data-automation-id=applyFlowPage]', question: '[data-automation-id^=formField-]', title: 'legend, label' },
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
    // One question holding several boxes (Ashby's Education: School, Degree, Start Date Month…): name each box, not the question.
    if (q && q.querySelectorAll('input:not([type=checkbox]):not([type=radio]), select, textarea').length > 1) {
      const own = ownLabel(el) || groupLabel(els);
      const hint = el.tagName === 'SELECT' && !el.options[0]?.value ? text(el.options[0]) : '';
      if (own) return `${own} ${hint}`.trim();
    }
    const title = q && text(q.querySelector(site.title));
    if (title) return title;
    const button = el.type === 'file' && /^(attach|upload|browse|choose|select|add)?( a| your)?( files?)?$/.test(norm(ownLabel(el)));
    if (els.length > 1 || el.type === 'radio' || button) return groupLabel(els) || ownLabel(el);
    return ownLabel(el) || el.getAttribute('placeholder') || '';
  }

  const auto = (id, root = document) => [...root.querySelectorAll(`[data-automation-id="${id}"]`)];
  const isDate = (el) => /^dateSection(Month|Day|Year)-input$/.test(el.dataset.automationId);
  // These draw their own box around an input that may be only as wide as its text.
  const faceOf = (el) => (isCombo(el) && el.closest('.select__control')) || inSearch(el);
  const inSearch = (el) => el.closest('[data-automation-id=multiSelectContainer]');
  const chosenItems = (box) => auto('selectedItem', box);

  const isCombo = (el) => el.getAttribute('role') === 'combobox' || el.getAttribute('aria-haspopup') === 'listbox';
  // Only this control's own menu. Pages can hold other, hidden option lists.
  function menuOptions(el) {
    const list = el.getRootNode().getElementById?.(el.getAttribute('aria-controls') || el.getAttribute('aria-owns') || '');
    const scope = list ?? el.closest('.select-shell, .select__container');
    return [...(scope?.querySelectorAll('[role=option]:not([aria-disabled=true])') ?? [])].filter(shown);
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
    el.tagName === 'BUTTON' ? (el.value && text(el)) :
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

  const signIn = () => !!site.workday && auto('signInContent').some(shown);

  // Workday names its boxes the same in every language: "name--legalName--firstName", "workExperience-107--jobTitle".
  function workdayFacts(f, q) {
    f.box = q;
    const id = q?.dataset.fkitId || f.els[0].id;
    const [, kind, n, key] = id.match(/^([A-Za-z]+)(?:-(\d+))?--(.+)$/) ?? [];
    if (n) f.entry = { kind, n };
    f.key = key?.replace(/-dateSection\w+-input$/, '');
    // Only these steps hold ordinary questions. The rest are diversity, disability and signatures.
    f.private = !q?.closest('[data-automation-id*=MyInfo], [data-automation-id*=MyExp], [data-automation-id*=Questions]') &&
      !/^(name|address|phoneNumber|emailAddress|source|previousWorker|country|workExperience|education|webAddress|skills|socialNetworkAccounts|\w*Questionnaire)$/.test(kind);
  }

  const SECTIONS = { workExperience: 'Work-Experience-section', education: 'Education-section', webAddress: 'Websites-section' };
  /** Opens empty entries under Work Experience, Education or Websites. "Add" is the only page button this ever presses. */
  async function addEntries(kind, count) {
    const section = document.querySelector(`[role=group][aria-labelledby="${SECTIONS[kind]}"]`);
    const panels = () => section.querySelectorAll('[role=group][aria-labelledby$="-panel"]').length;
    for (let i = 0; section && i < count; i++) {
      const before = panels();
      const add = auto('add-button', section).at(-1);
      if (!shown(add)) return;
      add.click();
      if (!(await until(() => panels() > before))) return;
    }
  }

  async function scan() {
    fields = [];
    if (signIn() || !frameSeen()) return [];
    const root = (site.root && document.querySelector(site.root)) || document.body;
    const groups = new Map();
    for (const el of root.querySelectorAll(`input, textarea, select, [class*=input-yesno]${site.workday ? ', button[aria-haspopup=listbox]' : ''}`)) {
      if (el.disabled || el.readOnly || el.getAttribute('aria-hidden') === 'true') continue;
      const yesno = el.matches('div');
      if (!yesno && el.closest('[class*=input-yesno]')) continue;
      const t = yesno ? 'yesno' : el.tagName === 'BUTTON' ? 'combo' : el.type;
      if (['hidden', 'password', 'submit', 'button', 'reset', 'image', 'search'].includes(t)) continue;
      // Trap boxes: a person never sees or fills these.
      if (/captcha|turnstile|beecatcher/i.test(`${el.name} ${el.id} ${el.dataset.automationId}`) || /robots only/i.test(ownLabel(el))) continue;
      // Every real upload belongs to a question; loose ones are the site's own "autofill from CV" box.
      if (t === 'file' && site.question && !el.closest(site.question)) continue;
      // Upload inputs are normally invisible, but the form around them must not be.
      if (t === 'file' && !seen(el) && !seen(el.closest(site.question ?? 'form') ?? el.parentElement)) continue;
      const choice = t === 'radio' || t === 'checkbox';
      // Styled tick boxes hide the real one behind their label.
      if (choice && ![el, el.parentElement, ...el.labels].some((e) => seen(e))) continue;
      if (t !== 'file' && !choice && !seen(faceOf(el) || el)) continue;
      const wrapper = el.closest(site.question ?? 'fieldset, [role=group]');
      const k = choice ? (t === 'checkbox' && wrapper) || (el.name && `${t}:${el.name}`) || el : isDate(el) ? wrapper : el;
      groups.has(k) ? groups.get(k).push(el) : groups.set(k, [el]);
    }
    for (const els of groups.values()) {
      const el = els[0];
      const type = el.matches('div') ? 'yesno' : isDate(el) ? 'date' : inSearch(el) ? 'search' : el.tagName === 'SELECT' ? 'select' : isCombo(el) ? 'combo' : el.tagName === 'TEXTAREA' ? 'textarea' : el.type;
      const label = site.workday && el.type === 'file' && el.closest('[data-automation-id=attachments-FileUpload]') ? 'Resume/CV' : labelOf(els);
      const f = { els, type, label, help: byIds(el, 'aria-describedby').slice(0, 600), options: [], multiple: type === 'checkbox' || !!el.multiple };
      const q = site.question && el.closest(site.question);
      if (site.workday) workdayFacts(f, q);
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
      } else if (type === 'date') f.current = els.map((e) => e.value).filter(Boolean).join('/');
      else if (type === 'search') f.current = chosenItems(q).map(text).join(', ');
      else if (type === 'combo') {
        f.current = comboValue(el);
        if (!f.current) {
          f.options = (await openMenu(el)).map(text);
          await closeMenu(el);
        }
      } else if (type === 'file') f.current = el.files.length ? el.files[0].name : q && auto('file-upload-item-name', q).length ? text(auto('file-upload-item-name', q)[0]) : text(document.body).includes(uploaded.get(label)) ? uploaded.get(label) : '';
      else f.current = el.value;
      if (f.choices) f.options = f.choices.map(([t]) => t);
      fields.push(f);
    }
    return fields.map(({ els, choices, box, ...f }, id) => ({ id, ...f }));
  }

  // shortcut: knows UK and US spellings only, add others when a site uses codes for them.
  const COUNTRY = { gbr: 'united kingdom', 'great britain': 'united kingdom', 'united states of america': 'united states', gb: 'united kingdom', uk: 'united kingdom', usa: 'united states', us: 'united states' };
  const country = (s) => COUNTRY[norm(s)] ?? norm(s);
  function pick(options, wanted) {
    const w = norm(wanted);
    const bare = (o) => norm(text(o).replace(/\s*\(?\+\d+\)?$/, '')); // "United Kingdom+44"
    const parts = (s) => s.split(',');
    const place = (s) => `${norm(parts(s)[0])}|${country(parts(s).at(-1))}`;
    // Ashby's school results add the country and web address on lines below the name.
    const first = (o) => norm((o.innerText ?? '').split('\n')[0]);
    return (
      options.find((o) => norm(text(o)) === w || country(bare(o)) === country(wanted) || first(o) === w) ??
      (wanted.includes(',') ? options.find((o) => place(text(o)) === place(wanted)) : undefined)
    );
  }

  async function fillCombo(el, value) {
    let option = pick(await openMenu(el), value);
    // Only into a box a person can see: the option list is the page's own, but what is typed is the user's.
    if (!option && el.tagName !== 'BUTTON' && seen(el, faceOf(el) ? 1 : 8)) {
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
    if (el.tagName !== 'BUTTON') setValue(el, '');
    await closeMenu(el);
    return false;
  }

  // A Workday list you search: type, press Enter, click the entry with exactly that name.
  async function fillSearch(box, values) {
    const input = box.querySelector('[data-automation-id=multiSelectContainer] input');
    // Chosen entries and other lists' leftovers look like results too.
    let old = new Set();
    const rows = () => auto('promptOption').filter((o) => shown(o) && !old.has(o) && !o.closest('[data-automation-id=selectedItem]'));
    // "Python (Programming Language)" is Python, but a plain "Python" comes first.
    const pickEntry = (els, v) => pick(els, v) ?? els.find((o) => norm(text(o).replace(/\s*\([^)]*\)$/, '')) === norm(v));
    const close = async () => {
      setValue(input, '');
      // Workday closes the list on a press on the page background, not on blur.
      document.querySelector(site.root).dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await until(() => !rows().length, 1000);
    };
    const missing = [];
    for (const v of values) {
      const before = chosenItems(box).map(text);
      old = new Set(auto('promptOption'));
      focusOn(input);
      setValue(input, v.replace(/ *\(?\+\d+\)?$/, ''));
      for (const type of ['keydown', 'keyup']) input.dispatchEvent(new KeyboardEvent(type, { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true }));
      const added = () => chosenItems(box).filter((c) => !before.includes(text(c)));
      // With no match Workday lists everything again, so wait for the right name and ignore the rest.
      const found = await until(() => added()[0] || pickEntry(rows(), v), 4000);
      if (found && !added().length) {
        click(found);
        await until(() => added().length, 1500);
      }
      // When one entry fits the search, Workday picks it unasked. Take it out again if it is not ours.
      for (const c of added()) if (!pickEntry([c], v)) auto('DELETE_charm', c)[0]?.click();
      await close();
      if (!pickEntry(chosenItems(box), v)) missing.push(v);
    }
    return missing.length ? missing : true;
  }

  // Workday redraws the date after each part, so find the boxes again every time.
  async function fillDate(box, value) {
    const [year, month, day] = value.split('-');
    const parts = { Month: month, Day: day, Year: year };
    const input = (p) => auto(`dateSection${p}-input`, box)[0];
    const wanted = Object.keys(parts).filter(input);
    if (wanted.some((p) => !parts[p])) return false;
    // Changing one part can wipe another, so go round again until they all hold.
    const wrong = () => wanted.filter((p) => Number(input(p)?.value) !== Number(parts[p]));
    for (let i = 0; i < 3 && wrong().length; i++)
      for (const p of wrong().reverse()) {
        focusOn(input(p));
        setValue(input(p), String(Number(parts[p])));
        leave(input(p));
        await wait(120);
      }
    return !wrong().length;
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
    // The page may have hidden it since it was read.
    if (f.type !== 'file' && !f.choices && !seen(faceOf(el) || el)) return false;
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
    if (f.type === 'date') return fillDate(f.box, values[0]);
    if (f.type === 'search') return fillSearch(f.box, values);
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

  const CONTROLS = 'input:not([type=hidden], [type=submit], [type=button]), textarea, select, button[aria-haspopup], [role=combobox], [role=radio], [role=checkbox], [contenteditable=true]';
  // A box with its question: as far up as it is alone there, and never as far as an advert.
  function questionOf(el) {
    const alone = (box) => [...box.querySelectorAll(CONTROLS)].every((c) => c === el || el.contains(c) || c.contains(el) || (el.name && c.name === el.name));
    let box = el;
    while (box.parentElement && box.parentElement !== document.body && alone(box.parentElement) && box.parentElement.innerText?.length < 600) box = box.parentElement;
    return box;
  }
  function textWithout(skip) {
    const read = (el) => {
      if (skip.includes(el) || getComputedStyle(el).display === 'none') return '';
      if (!skip.some((s) => el.contains(s))) return el.innerText ?? '';
      return [...el.childNodes].map((n) => (n.nodeType === 3 ? n.data.trim() : n.nodeType === 1 ? read(n) : '')).filter(Boolean).join('\n');
    };
    return read(document.body);
  }
  /** The page without its form: the questions and the answers shown there are not part of the advert. */
  function pageText() {
    const outside = (forms) => [...document.querySelectorAll(CONTROLS)].filter((el) => !forms.some((f) => f.contains(el))).map(questionOf);
    const forms = [...document.querySelectorAll(site.root ? `${site.root}, form` : 'form')];
    const text = textWithout([...forms, ...outside(forms)]);
    // Some sites wrap the whole page in one form.
    return text.length >= 200 || site.root ? text : textWithout(outside([]));
  }

  /** The advert. Lever and Ashby keep it on the page above the form. */
  async function jobText() {
    const parent = location.pathname.match(/^(.*)\/(?:apply(?:\/\w+)?|application)\/?$/)?.[1];
    if (parent) {
      try {
        const doc = new DOMParser().parseFromString(await (await fetch(parent)).text(), 'text/html');
        const ld = [...doc.querySelectorAll('script[type="application/ld+json"]')].map((s) => JSON.parse(s.textContent)).find((j) => j.description);
        if (ld) return `${ld.title}\n${new DOMParser().parseFromString(ld.description, 'text/html').body.textContent}`.slice(0, 30000);
      } catch (e) {
        console.warn('[Job Autofill] could not read the advert page', e);
      }
    }
    return pageText().slice(0, 30000);
  }

  return { known: !!site.host, steps: !!site.workday, signIn, addEntries, scan, fill, focus, jobText };
})();
