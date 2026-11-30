let currentTheme = 'light';

function ensureAppAttr(){
  const html = document.documentElement;
  if (!html.dataset.bbApp && !html.getAttribute('data-bb-app')) {
    html.setAttribute('data-bb-app', 'tor');
  }
}

function applyMode(mode){
  const html = document.documentElement;
  ensureAppAttr();
  if (mode === 'light') {
    html.removeAttribute('data-bb-mode');
  } else {
    html.setAttribute('data-bb-mode', mode);
  }
  html.dataset.theme = (mode === 'light' ? 'light' : 'dark');
  currentTheme = mode;
}

export function initShell(opts = {}){
  try {
    const stored = localStorage.getItem('torreader3d-bb-mode');
    const mode = (stored === 'light' || stored === 'dark' || stored === 'hc') ? stored : 'light';
    applyMode(mode);
  } catch (e) {
    applyMode('light');
  }

  document.dispatchEvent(new CustomEvent('shell:theme', { detail: { theme: currentTheme, mode: currentTheme } }));

  const btnTheme = document.getElementById('btn-theme');
  if (btnTheme) {
    btnTheme.addEventListener('click', cycleMode);
  }

  document.addEventListener('click', (e) => {
    const tab = e.target.closest('.panel-tab[data-tab]');
    if (!tab) return;
    const tabsContainer = tab.closest('.panel-tabs');
    if (!tabsContainer) return;
    const tabName = tab.dataset.tab;
    tabsContainer.querySelectorAll('.panel-tab').forEach(t => {
      t.classList.remove('active');
      t.removeAttribute('aria-selected');
    });
    tab.classList.add('active');
    tab.setAttribute('aria-selected', 'true');
    const contentId = '#tab-' + tabName;
    tabsContainer.parentElement.querySelectorAll('.panel-content').forEach(c => {
      c.classList.remove('active');
    });
    const targetContent = tabsContainer.parentElement.querySelector(contentId);
    if (targetContent) targetContent.classList.add('active');
  });

  document.addEventListener('click', (e) => {
    const header = e.target.closest('.tree-section-header');
    if (!header) return;
    const section = header.closest('.tree-section');
    if (section) {
      section.classList.toggle('collapsed');
    }
  });
}

export function cycleMode(){
  const next = currentTheme === 'light' ? 'dark' : (currentTheme === 'dark' ? 'hc' : 'light');
  setTheme(next);
  return next;
}

export function setTheme(name){
  if (name !== 'light' && name !== 'dark' && name !== 'hc') return;
  applyMode(name);
  const tb = document.getElementById('btn-theme');
  if (tb) tb.dataset.mode = name;   // dau hieu tuc thi tren nut (phan hoi trong chinh khung bam)
  try {
    localStorage.setItem('torreader3d-bb-mode', name);
  } catch (e) {}
  document.dispatchEvent(new CustomEvent('shell:theme', { detail: { theme: name, mode: name } }));
}

export function toggleTheme(){
  cycleMode();
}

export function getTheme(){
  return currentTheme;
}

export function toast(msg, ms = 2600){
  let host = document.getElementById('toast-host');
  if (!host) {
    host = document.createElement('div');
    host.id = 'toast-host';
    document.body.appendChild(host);
  }
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = msg;
  host.appendChild(el);
  setTimeout(() => {
    el.style.animation = 'slideIn .2s ease reverse';
    setTimeout(() => el.remove(), 200);
  }, ms);
}

export function hint(text){
  const bar = document.getElementById('hint-bar');
  if (bar) bar.textContent = text;
}

export function status({left, center, right} = {}){
  const bar = document.getElementById('status-bar');
  if (!bar) return;
  if (left !== undefined) {
    let el = bar.querySelector('#sb-left');
    if (!el) {
      el = document.createElement('div');
      el.id = 'sb-left';
      bar.insertBefore(el, bar.firstChild);
    }
    el.textContent = left;
  }
  if (center !== undefined) {
    let el = bar.querySelector('#sb-center');
    if (!el) {
      el = document.createElement('div');
      el.id = 'sb-center';
      bar.appendChild(el);
    }
    el.textContent = center;
  }
  if (right !== undefined) {
    let el = bar.querySelector('#sb-right');
    if (!el) {
      el = document.createElement('div');
      el.id = 'sb-right';
      bar.appendChild(el);
    }
    el.textContent = right;
  }
}

window.__verseTheme = { set: setTheme, get: getTheme, cycle: cycleMode };
