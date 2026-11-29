// Indicadores visuais dos itens coletáveis no cenário (PROT 68429).
// Reaproveita g.pickups (spawn/coleta existentes), Arena.los (linha de visão) e g.settings.
// Um único laço por quadro, elementos DOM em pool e linha de visão recalculada em rodízio.
import { ITEMS } from './items.js';
import { icon, weaponIcon } from './icons.js';
import { tr } from './i18n.js';

// categoria visual de cada item (a partir de ITEMS[type].cat e do tipo real)
export const MARK_CATS = {
  heal: { label: 'Vida', color: '#E53935', shape: 'circle', prio: 3 },
  ammo: { label: 'Munição', color: '#FFC107', shape: 'square', prio: 2 },
  weapon: { label: 'Arma', color: '#FF8A3D', shape: 'diamond', prio: 4 },
  gear: { label: 'Equipamento', color: '#29B6F6', shape: 'square', prio: 4 },
  util: { label: 'Utilitário', color: '#2ECC71', shape: 'triangle', prio: 3 },
  consumable: { label: 'Consumível', color: '#B388FF', shape: 'circle', prio: 1 },
  crate: { label: 'Caixa de suprimentos', color: '#C8904A', shape: 'square', prio: 2 },
};
const RARE = new Set(['Rara', 'Épica', 'Lendária']);

export function markCat(type) {
  const it = ITEMS[type];
  if (!it) return 'consumable';
  if (type === 'medkit') return 'heal';
  if (type === 'ammo') return 'ammo';
  if (type === 'supply') return 'crate';
  if (it.cat === 'weapon') return 'weapon';
  if (it.cat === 'gear') return 'gear';
  if (it.cat === 'util') return 'util';
  return 'consumable';
}

// filtro de categorias exposto nas configurações
export const MARK_FILTERS = {
  all: null,
  survive: new Set(['heal', 'ammo', 'crate']),
  arsenal: new Set(['weapon', 'gear', 'util']),
};

const NEAR = 3.2; // mostra nome e instrução de coleta
const POOL_MAX = 14; // limite de indicadores ativos

export class ItemMarkers {
  constructor(g, parent, v3) {
    this.g = g;
    this.v = v3;
    this.layer = document.createElement('div');
    this.layer.className = 'imk-layer';
    parent.prepend(this.layer);
    this.pool = [];
    this.used = new Map(); // pickup -> el
    this.pops = [];
    this.losCursor = 0;
    this.stats = { active: 0, visible: 0, hiddenLos: 0 };
  }

  mk(c) {
    const el = this.pool.pop() || this.build();
    const cat = markCat(c.type);
    const it = ITEMS[c.type] || {};
    if (el._type !== c.type) {
      el._type = c.type;
      el.dataset.cat = cat;
      el.style.setProperty('--ic', MARK_CATS[cat].color);
      el._ico.replaceChildren(it.cat === 'weapon' && it.weapon ? weaponIcon(it.weapon) : icon(it.icon || 'star'));
      el._name.textContent = tr(it.name || c.type);
      el._hint.textContent = '';
    }
    el.className = 'imk';
    el._tier = el._named = el._exp = el._tr = undefined;
    this.layer.append(el);
    return el;
  }

  build() {
    const el = document.createElement('div');
    el.className = 'imk';
    el._ico = document.createElement('span');
    el._ico.className = 'imk-ico';
    const txt = document.createElement('span');
    txt.className = 'imk-txt';
    el._name = document.createElement('b');
    el._hint = document.createElement('small');
    txt.append(el._name, el._hint);
    el.append(el._ico, txt);
    return el;
  }

  release(el) {
    el.remove();
    if (this.pool.length < POOL_MAX) this.pool.push(el);
  }

  clear() {
    // coleta validada no mesmo quadro em que o jogo pausou (ex.: arma nova): mantém a confirmação
    for (const [c, el] of this.used) if (c.taken && c.type !== 'supply') this.pop(el, c); else this.release(el);
    this.used.clear();
  }

  // alcance base proporcional à arena, ajustado pela preferência do jogador
  range() {
    const A = this.g.arena;
    const base = A ? Math.max(10, Math.min(20, Math.min(A.W, A.D) * 0.42)) : 14;
    return base * (this.g.settings.itemMarkRange ?? 1);
  }

  update(dt) {
    const g = this.g;
    const s = g.settings;
    const on = s.itemMarks !== false && g.state === 'playing' && g.arena && g.camera && !g.demo;
    if (this._on !== on) this.layer.classList.toggle('hidden', !(this._on = on));
    this.updatePops();
    if (!on) {
      if (this.used.size) this.clear();
      return;
    }
    const alpha = s.itemMarkAlpha ?? 0.9;
    if (this._alpha !== alpha) this.layer.style.setProperty('--imk-a', (this._alpha = alpha));
    const A = g.arena;
    const me = g.players[g.mode === 'pvp' ? g.pvpLocalIdx || 0 : 0] || g.players[0];
    if (!me) return;
    const filt = MARK_FILTERS[s.itemMarkCats || 'all'];
    const R = this.range();
    const W = window.innerWidth;
    const H = window.innerHeight;
    // 1) candidatos: vivos, dentro do alcance (ou raros até 1,4x), do filtro
    const cand = [];
    for (const c of g.pickups) {
      if (c.taken) continue;
      const cat = markCat(c.type);
      if (filt && !filt.has(cat)) continue;
      const d = Math.hypot(c.x - me.pos.x, c.z - me.pos.z);
      const rare = RARE.has(ITEMS[c.type]?.rarity);
      if (d > (rare ? R * 1.4 : R)) continue;
      cand.push({ c, d, cat, rare, score: d - MARK_CATS[cat].prio * 1.5 - (rare ? 3 : 0) });
    }
    cand.sort((a, b) => a.score - b.score);
    if (cand.length > POOL_MAX) cand.length = POOL_MAX;
    // 2) linha de visão em rodízio (3 checagens por quadro, cache por item)
    const nLos = Math.min(cand.length, 3);
    for (let k = 0; k < nLos; k++) {
      const e = cand[(this.losCursor + k) % cand.length];
      e.c._los = A.los(me.pos.x, me.pos.z, e.c.x, e.c.z);
    }
    this.losCursor += nLos;
    const keep = new Set();
    let vis = 0;
    // só o item mais próximo mostra nome/instrução (evita rótulos sobrepostos)
    let named = null;
    for (const e of cand) if (e.d < NEAR && (e.c._los || e.d <= 1.6) && (!named || e.d < named.d)) named = e;
    let hid = 0;
    for (const e of cand) {
      const { c, d } = e;
      if (c._los === undefined) c._los = A.los(me.pos.x, me.pos.z, c.x, c.z);
      if (!c._los && d > 1.6) {
        hid++;
        continue; // atrás de parede/estrutura: não revela
      }
      // posição real no mundo (inclui o salto de dentro da caixa)
      let x = c.x;
      let z = c.z;
      let lift = 0;
      if (c.popT > 0 && c.sx !== undefined) {
        const f = 1 - c.popT / 0.45;
        x = c.sx + (c.x - c.sx) * f;
        z = c.sz + (c.z - c.sz) * f;
        lift = Math.sin(f * Math.PI) * 1.1;
      }
      const y = (c.type === 'supply' ? 1.25 : 1.35 + Math.sin(c.t * 3) * 0.08) + lift;
      this.v.set(x, y, z).project(g.camera);
      if (this.v.z > 1 || this.v.x < -1.05 || this.v.x > 1.05 || this.v.y < -1.05 || this.v.y > 1.1) continue; // fora da câmera
      const sx = ((this.v.x + 1) / 2) * W;
      const sy = ((1 - this.v.y) / 2) * H;
      let el = this.used.get(c);
      if (!el) {
        el = this.mk(c);
        this.used.set(c, el);
      }
      keep.add(c);
      vis++;
      const near = d < NEAR;
      const tier = near ? 'near' : d < R * 0.55 ? 'mid' : 'far';
      if (el._tier !== tier) {
        el._tier = tier;
        el.classList.toggle('near', near);
        el.classList.toggle('far', tier === 'far');
      }
      const showName = near && named?.c === c && s.itemNames !== false;
      if (el._named !== showName) el.classList.toggle('named', (el._named = showName));
      if (showName) {
        const hint = tr(c.type === 'supply' ? 'Encoste ou atire para abrir' : 'Passe por cima para coletar');
        if (el._hint.textContent !== hint) el._hint.textContent = hint;
      }
      const exp = c.life - c.t < 6;
      if (el._exp !== exp) el.classList.toggle('expiring', (el._exp = exp));
      const tf = `translate(${Math.round(sx)}px, ${Math.round(sy)}px)`;
      if (el._tr !== tf) el.style.transform = el._tr = tf;
    }
    // 3) libera os que saíram; se foi coleta validada (taken), mostra confirmação
    for (const [c, el] of this.used) {
      if (keep.has(c)) continue;
      this.used.delete(c);
      if (c.taken && c.type !== 'supply') this.pop(el, c);
      else this.release(el);
    }
    this.stats.active = this.used.size;
    this.stats.visible = vis;
    this.stats.hiddenLos = hid;
  }

  pop(el, c) {
    el.className = 'imk got';
    el.dataset.cat = markCat(c.type);
    this.pops.push({ el, end: performance.now() + 450 });
    this.stats.pops = (this.stats.pops || 0) + 1;
    this.stats.popAt = performance.now();
  }

  updatePops() {
    const now = performance.now();
    for (let i = this.pops.length - 1; i >= 0; i--) {
      const p = this.pops[i];
      if (now >= p.end) {
        this.pops.splice(i, 1);
        this.release(p.el);
      }
    }
  }
}
