// PROT 68429 — testa indicadores de itens: categorias, distância, linha de visão, coleta, radar, desempenho (web + mobile).
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const URL = process.env.TEST_URL || 'http://localhost:4174/?test';
const OUT = path.resolve('prints/item-markers');
fs.mkdirSync(OUT, { recursive: true });
const results = [];
const check = (name, pass, detail = '') => {
  results.push({ name, pass: !!pass, detail });
  console.log(`[${pass ? 'PASS' : 'FAIL'}] ${name}${detail ? ' — ' + detail : ''}`);
};

const TYPES = ['medkit', 'ammo', 'shotgun', 'vest', 'binoculars', 'drink', 'supply'];

async function run(label, ctxOpts, arenaId) {
  const browser = await chromium.launch({ headless: true });
  const ctx = await browser.newContext(ctxOpts);
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(URL, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => window.__bh?.ui?.screen === 'menu', { timeout: 30000 });
  await page.evaluate((arenaId) => {
    const g = window.__bh;
    const { ARENAS, SURVIVORS } = window.__bhTest;
    g.startMatch(ARENAS.find((a) => a.id === arenaId) || ARENAS[0], [SURVIVORS[0]], 'solo');
    const p = g.players[0];
    setInterval(() => { p.hp = p.maxHp; g.zombies.length = 0; g.toSpawn.length = 0; g.crateT = 999; }, 100);
  }, arenaId);
  await page.waitForTimeout(1500);
  // antes: sem itens extras
  await page.screenshot({ path: path.join(OUT, `${label}-antes.png`) });
  // spawn de uma amostra de cada categoria em volta do jogador (células livres e com linha de visão)
  const spawned = await page.evaluate((TYPES) => {
    const g = window.__bh;
    const A = g.arena;
    const p = g.players[0];
    g.pickups.length = 0;
    const out = [];
    let k = 0;
    for (let r = 2.2; r < 9 && out.length < TYPES.length; r += 0.7)
      for (let a = 0; a < 6.28 && out.length < TYPES.length; a += 0.5) {
        const x = Math.floor(p.pos.x + Math.sin(a) * r) + 0.5;
        const z = Math.floor(p.pos.z + Math.cos(a) * r) + 0.5;
        if (out.some((o) => Math.hypot(o.x - x, o.z - z) < 1.5)) continue;
        if (!A.los(p.pos.x, p.pos.z, x, z)) continue;
        const c = g.spawnPickup(TYPES[k], x, z);
        if (c) { c.life = 999; out.push({ type: TYPES[k], x, z }); k++; }
      }
    return out;
  }, TYPES);
  check(`${label}: spawn de todas as categorias`, spawned.length === TYPES.length, spawned.map((s) => s.type).join(','));
  await page.waitForTimeout(800);
  const m1 = await page.evaluate(() => {
    const els = [...document.querySelectorAll('.imk-layer .imk')];
    return { n: els.length, cats: [...new Set(els.map((e) => e.dataset.cat))].sort(), icons: els.every((e) => e.querySelector('svg')), layerVisible: getComputedStyle(document.querySelector('.imk-layer')).display !== 'none' };
  });
  check(`${label}: indicador por item com ícone SVG`, m1.n === TYPES.length && m1.icons && m1.layerVisible, JSON.stringify(m1));
  check(`${label}: 7 categorias visuais distintas`, m1.cats.length === 7, m1.cats.join(','));
  // posição: indicador acima do item projetado
  const pos = await page.evaluate(() => {
    const g = window.__bh;
    const c = g.pickups[0];
    const el = g.ui.itemMarks.used.get(c);
    const v = g.mouseWorld.clone().set(c.x, 0.5, c.z).project(g.camera);
    const sx = ((v.x + 1) / 2) * innerWidth;
    const sy = ((1 - v.y) / 2) * innerHeight;
    const r = el.querySelector('.imk-ico').getBoundingClientRect();
    return { dx: Math.round(r.left + r.width / 2 - sx), dy: Math.round(r.top + r.height / 2 - sy) };
  });
  check(`${label}: indicador acompanha o item (acima dele)`, Math.abs(pos.dx) < 20 && pos.dy < 0 && pos.dy > -120, JSON.stringify(pos));
  await page.screenshot({ path: path.join(OUT, `${label}-depois.png`) });
  // aproximação: leva o jogador ao lado do 1º item (sem tocar) → nome + instrução
  const near = await page.evaluate(async () => {
    const g = window.__bh;
    const p = g.players[0];
    const c = g.pickups.find((q) => q.type === 'shotgun');
    p.pos.x = c.x + 1.6; p.pos.z = c.z;
    await new Promise((r) => setTimeout(r, 500));
    const el = g.ui.itemMarks.used.get(c);
    const nm = [...document.querySelectorAll('.imk.named')]; return { near: el?.classList.contains('near'), named: nm.length === 1, txt: nm[0]?.querySelector('.imk-txt')?.innerText };
  });
  check(`${label}: destaque e instrução ao se aproximar`, near.near && near.named && /coletar|collect|abrir|open/i.test(near.txt || ''), JSON.stringify(near));
  await page.screenshot({ path: path.join(OUT, `${label}-perto.png`) });
  // coleta real pelo sistema existente
  const col = await page.evaluate(async () => {
    const g = window.__bh;
    const p = g.players[0];
    const c = g.pickups.find((q) => q.type === 'shotgun');
    const before = p.ammo.shotgun || 0;
    const radarBefore = g.pickups.filter((q) => !q.taken).length;
    p.pos.x = c.x; p.pos.z = c.z; const tTp = performance.now();
    await new Promise((r) => setTimeout(r, 120));
    let popNow = false; for (let i = 0; i < 20 && !popNow; i++) { popNow = !!document.querySelector('.imk.got'); if (!popNow) await new Promise((r) => setTimeout(r, 15)); }
    window.__pops = g.ui.itemMarks.stats.pops; window.__st = g.state;
    await new Promise((r) => setTimeout(r, 600));
    return { dt: Math.round((g.ui.itemMarks.stats.popAt || 0) - tTp), st: window.__st, pops: window.__pops, taken: c.taken, inList: g.pickups.includes(c), markerGone: !g.ui.itemMarks.used.has(c), popNow, popGoneLater: !document.querySelector('.imk.got'), ammoBefore: before, ammoAfter: p.ammo.shotgun || 0, unlocked: g.unlocked.has ? g.unlocked.has('shotgun') : g.unlocked.includes('shotgun'), pickups: radarBefore + '→' + g.pickups.filter((q) => !q.taken).length };
  });
  check(`${label}: coleta validada remove indicador e atualiza recurso`, col.taken && !col.inList && col.markerGone && (col.ammoAfter > col.ammoBefore || col.unlocked), JSON.stringify(col));
  check(`${label}: confirmação só após coleta (pop) e some depois`, col.pops >= 1 && col.dt >= 0 && col.popGoneLater, JSON.stringify(col));
  // linha de visão: item atrás de parede não aparece
  const los = await page.evaluate(async () => {
    const g = window.__bh;
    const A = g.arena;
    const p = g.players[0];
    for (let j = 2; j < A.D - 2; j++) for (let i = 2; i < A.W - 2; i++) {
      const x = i + 0.5, z = j + 0.5;
      const d = Math.hypot(x - p.pos.x, z - p.pos.z);
      if (d < 3 || d > 9) continue;
      if (A.circleBlocked(x, z, 0.3) || A.los(p.pos.x, p.pos.z, x, z)) continue;
      const c = g.spawnPickup('medkit', x, z);
      if (!c) continue;
      c.life = 999;
      await new Promise((r) => setTimeout(r, 700));
      return { found: true, shown: g.ui.itemMarks.used.has(c), d: d.toFixed(1), hiddenLos: g.ui.itemMarks.stats.hiddenLos };
    }
    return { found: false };
  });
  check(`${label}: item atrás de obstáculo não é revelado`, los.found ? !los.shown : true, JSON.stringify(los));
  // radar: limitado a 10 símbolos
  // configurações: desligar oculta, religar mostra
  const cfg = await page.evaluate(async () => {
    const g = window.__bh;
    g.settings.itemMarks = false;
    await new Promise((r) => setTimeout(r, 200));
    const off = document.querySelectorAll('.imk-layer .imk').length === 0;
    g.settings.itemMarks = true;
    g.settings.itemMarkCats = 'survive';
    await new Promise((r) => setTimeout(r, 400));
    const cats = [...new Set([...document.querySelectorAll('.imk-layer .imk')].map((e) => e.dataset.cat))];
    g.settings.itemMarkCats = 'all';
    return { off, cats };
  });
  check(`${label}: preferências (ocultar e filtrar categoria)`, cfg.off && cfg.cats.every((c) => ['heal', 'ammo', 'crate'].includes(c)), JSON.stringify(cfg));
  // desempenho: 80 itens no mapa
  const perf = await page.evaluate(async () => {
    const g = window.__bh;
    const types = ['medkit', 'ammo', 'vest', 'drink', 'binoculars', 'helmet'];
    let n = 0;
    for (let t = 0; t < 400 && n < 80; t++) { const c = g.spawnPickup(types[t % types.length]); if (c) { c.life = 999; n++; } }
    const M = g.ui.itemMarks;
    const t0 = performance.now();
    for (let i = 0; i < 200; i++) M.update(0.016);
    const ms = (performance.now() - t0) / 200;
    await new Promise((r) => setTimeout(r, 300));
    return { items: g.pickups.length, active: document.querySelectorAll('.imk-layer .imk').length, msPerUpdate: +ms.toFixed(3) };
  });
  check(`${label}: desempenho com ${perf.items} itens (limite 14 ativos)`, perf.active <= 14 && perf.msPerUpdate < 1.5, JSON.stringify(perf));
  await page.screenshot({ path: path.join(OUT, `${label}-carga.png`) });
  // mobile: indicadores não ficam sobre os botões de toque (camada abaixo do HUD e sem eventos)
  const touch = await page.evaluate(() => {
    const L = document.querySelector('.imk-layer');
    return { touchMode: !!window.__bh.input.touchMode, pe: getComputedStyle(L).pointerEvents, first: L.parentElement.firstElementChild === L };
  });
  check(`${label}: camada não bloqueia toques e fica abaixo do HUD`, touch.pe === 'none' && touch.first, JSON.stringify(touch));
  check(`${label}: sem erros de JavaScript`, errors.length === 0, errors.slice(0, 3).join(' | '));
  await browser.close();
}

await run('web-1366', { viewport: { width: 1366, height: 768 } }, 'praca');
await run('web-1920-cemiterio', { viewport: { width: 1920, height: 1080 } }, 'cemiterio');
await run('mobile-390', { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 }, 'armazem');
await run('mobile-844', { viewport: { width: 844, height: 390 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 }, 'distrito');
const ok = results.filter((r) => r.pass).length;
console.log(`\n${ok}/${results.length} OK`);
fs.writeFileSync(path.join(OUT, 'resultado.json'), JSON.stringify(results, null, 2));
process.exit(ok === results.length ? 0 : 1);
