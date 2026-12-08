/**
 * Progress chart from metrics.timeline: an SVG line per controller.
 *
 * Usage:
 *   node plotProgress.mjs <suite output dir | *.metrics.json ...> [--out progress.svg]
 *        [--metric share|proximity] [--target N]
 *
 * share:     mean share of the total score held by each controller (the first
 *            table in the suite summary, but at every recorded round).
 * proximity: mean total score as a fraction of the absolute score target
 *            (the target comes from the iteration config next to each metrics
 *            file, or from --target).
 *
 * Same survivorship rule as progress.mjs: a game only counts at rounds it
 * reached. A line turns dashed where fewer than half of the games in the
 * chart still count, and a strip under the chart shows how many games remain.
 * No dependencies. renderProgressSvg() is pure and is what the test covers.
 */
import { readdirSync, readFileSync, statSync, writeFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { progressStats } from './progress.mjs';

const COLORS = ['#2f5d8a', '#c0504d', '#4f9a4a', '#d49b1a', '#7d5aa6', '#2a9d9d', '#8c6d4f', '#666666'];
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function allRounds(games) {
  const set = new Set();
  for (const g of games) for (const e of g.metrics?.timeline || []) if (Number.isFinite(e.round)) set.add(e.round);
  return [...set].sort((a, b) => a - b);
}

/** Pure. games: [{ cell, metrics, winCondition }]. Returns an SVG string, or null when there is nothing to draw. */
export function renderProgressSvg(games, { metric = 'share', title = 'Progress by round' } = {}) {
  if (metric !== 'share' && metric !== 'proximity') throw new Error(`unknown metric: ${metric}`);
  const rounds = allRounds(games);
  if (!rounds.length) return null;
  const stats = progressStats(games, rounds);
  const value = cell => (metric === 'share' ? cell.share : cell.proximity);
  const series = stats.controllers.map(c => ({
    key: c.key,
    points: rounds.filter(r => c.byRound[r] && value(c.byRound[r]) !== null && value(c.byRound[r]) !== undefined)
      .map(r => ({ round: r, v: value(c.byRound[r]), n: c.byRound[r].n })),
  })).filter(s => s.points.length);
  if (!series.length) return null;

  const nMax = Math.max(...series.flatMap(s => s.points.map(p => p.n)));
  const vMax = metric === 'share' ? Math.max(0.5, Math.ceil(Math.max(...series.flatMap(s => s.points.map(p => p.v))) * 10) / 10)
    : Math.max(0.1, Math.ceil(Math.max(...series.flatMap(s => s.points.map(p => p.v))) * 10) / 10);
  const W = 760, H = 420, L = 56, R = 150, T = 36, B = 78, plotW = W - L - R, plotH = H - T - B;
  const rMin = rounds[0], rMax = rounds[rounds.length - 1];
  const x = r => L + (rMax === rMin ? plotW / 2 : (r - rMin) / (rMax - rMin) * plotW);
  const y = v => T + plotH - (v / vMax) * plotH;
  const out = [];
  out.push(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" font-family="system-ui,sans-serif" font-size="12">`);
  out.push(`<rect width="${W}" height="${H}" fill="#fff"/>`);
  out.push(`<text x="${L}" y="20" font-size="15" font-weight="600">${esc(title)}</text>`);
  for (let i = 0; i <= 5; i++) {
    const v = vMax * i / 5, yy = y(v);
    out.push(`<line x1="${L}" x2="${L + plotW}" y1="${yy}" y2="${yy}" stroke="#e6e1e3"/>`);
    out.push(`<text x="${L - 6}" y="${yy + 4}" text-anchor="end" fill="#555">${(v * 100).toFixed(0)}%</text>`);
  }
  const ticks = 6;
  for (let i = 0; i <= ticks; i++) {
    const r = Math.round(rMin + (rMax - rMin) * i / ticks), xx = x(r);
    out.push(`<line x1="${xx}" x2="${xx}" y1="${T + plotH}" y2="${T + plotH + 4}" stroke="#888"/>`);
    out.push(`<text x="${xx}" y="${T + plotH + 17}" text-anchor="middle" fill="#555">R${r}</text>`);
  }
  out.push(`<text x="14" y="${T + plotH / 2}" transform="rotate(-90 14 ${T + plotH / 2})" text-anchor="middle" fill="#555">${metric === 'share' ? 'mean share of total score' : 'mean total / score target'}</text>`);
  series.forEach((s, i) => {
    const color = COLORS[i % COLORS.length];
    // split into solid and dashed runs by whether at least half of the games still count
    let run = [], dashed = null;
    const flush = () => {
      if (run.length > 1) out.push(`<polyline fill="none" stroke="${color}" stroke-width="2"${dashed ? ' stroke-dasharray="5 4" opacity="0.7"' : ''} data-controller="${esc(s.key)}" points="${run.map(p => `${x(p.round).toFixed(1)},${y(p.v).toFixed(1)}`).join(' ')}"/>`);
      else if (run.length === 1) out.push(`<circle cx="${x(run[0].round).toFixed(1)}" cy="${y(run[0].v).toFixed(1)}" r="2.5" fill="${color}" data-controller="${esc(s.key)}"/>`);
    };
    for (const p of s.points) {
      const d = p.n * 2 < nMax;
      if (dashed === null) dashed = d;
      if (d !== dashed) { const last = run[run.length - 1]; flush(); run = last ? [last] : []; dashed = d; }
      run.push(p);
    }
    flush();
    const ly = T + 14 + i * 18;
    out.push(`<line x1="${L + plotW + 14}" x2="${L + plotW + 34}" y1="${ly}" y2="${ly}" stroke="${color}" stroke-width="3"/>`);
    out.push(`<text x="${L + plotW + 40}" y="${ly + 4}" fill="#222">${esc(s.key)}</text>`);
  });
  // survivorship strip: games still counted at each round
  const nAt = r => Math.max(0, ...series.map(s => s.points.find(p => p.round === r)?.n ?? 0));
  const sy = T + plotH + 30, sh = 22;
  out.push(`<text x="${L - 6}" y="${sy + 15}" text-anchor="end" fill="#555">games</text>`);
  const bw = Math.max(1, plotW / rounds.length);
  for (const r of rounds) {
    const n = nAt(r);
    out.push(`<rect x="${(x(r) - bw / 2).toFixed(1)}" y="${sy}" width="${bw.toFixed(1)}" height="${sh}" fill="#2f5d8a" opacity="${(0.12 + 0.88 * n / Math.max(1, nMax)).toFixed(2)}"/>`);
  }
  out.push(`<text x="${L}" y="${sy + sh + 14}" fill="#555">darker = more games still running (max ${nMax}). Dashed line: fewer than half of the games remain.</text>`);
  out.push('</svg>');
  return out.join('\n');
}

function findMetrics(inputs) {
  const files = [];
  const walk = p => {
    const st = statSync(p);
    if (st.isDirectory()) for (const name of readdirSync(p).sort()) walk(path.join(p, name));
    else if (p.endsWith('.metrics.json')) files.push(p);
  };
  for (const i of inputs) walk(i);
  return files;
}

/**
 * The metrics file does not carry the win condition, so it is read from the
 * iteration config written next to it (iteration-N.config.json), else from
 * `target` (an absolute score target given on the command line).
 */
export function loadGames(files, { target = null } = {}) {
  const games = [];
  for (const f of files) {
    let metrics;
    try { metrics = JSON.parse(readFileSync(f, 'utf8')); } catch { continue; }
    let winCondition = target ? { absoluteScore: target } : null;
    try {
      const cfg = JSON.parse(readFileSync(f.replace(/\.metrics\.json$/, '.config.json'), 'utf8'));
      if (cfg?.winCondition?.absoluteScore) winCondition = cfg.winCondition;
    } catch { /* no config next to the metrics file */ }
    games.push({ cell: path.basename(path.dirname(f)), metrics, winCondition });
  }
  return games;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const args = process.argv.slice(2), inputs = [];
  let out = 'progress.svg', metric = 'share', target = null;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--out') out = args[++i];
    else if (args[i] === '--metric') metric = args[++i];
    else if (args[i] === '--target') target = Number(args[++i]);
    else inputs.push(args[i]);
  }
  if (!inputs.length) { console.error('usage: node plotProgress.mjs <suite output dir | *.metrics.json ...> [--out progress.svg] [--metric share|proximity] [--target N]'); process.exit(2); }
  const files = findMetrics(inputs);
  const svg = renderProgressSvg(loadGames(files, { target }), { metric });
  if (!svg) { console.error(`nothing to plot: ${files.length} metrics file(s), none with a usable timeline${metric === 'proximity' ? ' and winCondition' : ''}`); process.exit(1); }
  writeFileSync(out, svg + '\n');
  console.log(`wrote ${out} from ${files.length} metrics file(s)`);
}
