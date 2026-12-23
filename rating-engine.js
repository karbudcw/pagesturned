/* Pages Turned rating engine.
   Turns head-to-head picks into 1-100 scores. Each book starts at its gut
   rating (give or take PRIOR_SD points); every pick pulls the two books
   apart or together. The library's average always equals the average gut rating.

   A pick is { i: id, a: bookId, b: bookId, r: result, t: time } where r is
   2 = a clearly, 1 = a slightly, -1 = b slightly, -2 = b clearly, 0 = can't say.
   { i, x: bookId, t } sets a book aside. del: 1 marks an undone entry. */
(function (root) {
  const PRIOR_SD = 5;    // how far off a gut rating typically is, in points
  const NOISE = 2.5;     // how inconsistent picks are: a 5-point gap wins ~88%
  const CLEAR = 5;       // starting guess at the gap that feels like "clearly"

  const F = z => z > 35 ? 1 : z < -35 ? 0 : 1 / (1 + Math.exp(-z));

  /* Chance terms for one result, from the winner's side. u = gap / NOISE. */
  function terms(u, clear, c) {
    const lo = F(u - (clear ? c : 0));
    const hi = clear ? 0 : F(u - c);
    return { p: Math.max(lo - hi, 1e-12), g: 1 - lo - hi, h: lo * (1 - lo) + hi * (1 - hi) };
  }

  function cholesky(A, n) {
    const L = new Float64Array(n * n);
    for (let i = 0; i < n; i++) for (let j = 0; j <= i; j++) {
      let s = A[i * n + j];
      for (let k = 0; k < j; k++) s -= L[i * n + k] * L[j * n + k];
      L[i * n + j] = i === j ? Math.sqrt(s) : s / L[j * n + j];
    }
    return L;
  }
  function solve(L, n, b) {
    const x = Float64Array.from(b);
    for (let i = 0; i < n; i++) { for (let k = 0; k < i; k++) x[i] -= L[i * n + k] * x[k]; x[i] /= L[i * n + i]; }
    for (let i = n - 1; i >= 0; i--) { for (let k = i + 1; k < n; k++) x[i] -= L[k * n + i] * x[k]; x[i] /= L[i * n + i]; }
    return x;
  }

  /* items: [{ id, prior }]. Returns scores, uncertainty and the covariance. */
  function fit(items, picks) {
    const n = items.length, idx = new Map(items.map((b, i) => [b.id, i]));
    const games = [];
    for (const p of picks) {
      if (p.del || !p.r) continue;
      const a = idx.get(p.a), b = idx.get(p.b);
      if (a === undefined || b === undefined) continue;
      games.push(p.r > 0 ? [a, b, p.r === 2] : [b, a, p.r === -2]);
    }
    const x = Float64Array.from(items, b => b.prior);
    const w0 = 1 / (PRIOR_SD * PRIOR_SD);
    let clear = CLEAR, L = null;

    function newton(rounds) {
      for (let it = 0; it < rounds; it++) {
        const H = new Float64Array(n * n), g = new Float64Array(n);
        for (let i = 0; i < n; i++) { H[i * n + i] = w0; g[i] = -(x[i] - items[i].prior) * w0; }
        for (const [w, l, cl] of games) {
          const q = terms((x[w] - x[l]) / NOISE, cl, clear / NOISE);
          const gr = q.g / NOISE, h = q.h / (NOISE * NOISE);
          g[w] += gr; g[l] -= gr;
          H[w * n + w] += h; H[l * n + l] += h; H[w * n + l] -= h; H[l * n + w] -= h;
        }
        L = cholesky(H, n);
        const d = solve(L, n, g);
        let big = 0;
        for (let i = 0; i < n; i++) { const s = Math.max(-8, Math.min(8, d[i])); x[i] += s; big = Math.max(big, Math.abs(s)); }
        if (big < 0.002) break;
      }
    }
    newton(25);
    /* Learn this reader's own threshold for "clearly" once there is evidence. */
    if (games.length >= 40) {
      for (let pass = 0; pass < 2; pass++) {
        let best = -Infinity, pickC = clear;
        for (let c = 1.5; c <= 14; c += 0.25) {
          let ll = -Math.pow(Math.log(c / CLEAR) / 0.5, 2) / 2;
          for (const [w, l, cl] of games) ll += Math.log(terms((x[w] - x[l]) / NOISE, cl, c / NOISE).p);
          if (ll > best) { best = ll; pickC = c; }
        }
        clear = pickC;
        newton(25);
      }
    }
    /* Covariance = inverse of L L'. */
    const Li = new Float64Array(n * n), C = new Float64Array(n * n);
    for (let j = 0; j < n; j++) for (let i = j; i < n; i++) {
      let s = i === j ? 1 : 0;
      for (let k = j; k < i; k++) s -= L[i * n + k] * Li[k * n + j];
      Li[i * n + j] = s / L[i * n + i];
    }
    for (let i = 0; i < n; i++) for (let j = 0; j <= i; j++) {
      let s = 0;
      for (let k = i; k < n; k++) s += Li[k * n + i] * Li[k * n + j];
      C[i * n + j] = C[j * n + i] = s;
    }
    const score = new Map(), sd = new Map();
    items.forEach((b, i) => { score.set(b.id, x[i]); sd.set(b.id, Math.sqrt(C[i * n + i])); });
    return { score, sd, clear, games: games.length, x, C, n };
  }

  const pairKey = (a, b) => a < b ? a + '|' + b : b + '|' + a;

  /* The most informative matchup: close scores, high uncertainty, not seen
     before, and neither book in the last few picks. */
  function nextPair(items, picks, fitted, rand = Math.random) {
    const live = picks.filter(p => !p.del && p.a !== undefined);
    const seen = new Set(live.map(p => pairKey(p.a, p.b)));
    const { x, C, n } = fitted;
    for (const window of [6, 1, 0]) {
      const recent = new Set();
      if (window) live.slice(-window).forEach(p => { recent.add(p.a); recent.add(p.b); });
      let best = -1, pair = null;
      for (let i = 0; i < n; i++) {
        if (recent.has(items[i].id)) continue;
        for (let j = 0; j < i; j++) {
          if (recent.has(items[j].id) || seen.has(pairKey(items[i].id, items[j].id))) continue;
          const p = F((x[i] - x[j]) / NOISE);
          const v = p * (1 - p) * (C[i * n + i] + C[j * n + j] - 2 * C[i * n + j]) * (0.85 + 0.15 * rand());
          if (v > best) { best = v; pair = [items[i].id, items[j].id]; }
        }
      }
      if (pair) return rand() < 0.5 ? pair : [pair[1], pair[0]];
    }
    return null;
  }

  /* Place one new book against a library whose scores stay fixed.
     others: [{ id, score }]; picks: this book's picks, oldest first. */
  function place(id, gut, others, picks) {
    const at = new Map(others.map(o => [o.id, o.score]));
    let x = gut, h = 0;
    for (let it = 0; it < 40; it++) {
      let g = -(x - gut) / (PRIOR_SD * PRIOR_SD); h = 1 / (PRIOR_SD * PRIOR_SD);
      for (const p of picks) {
        if (p.del || !p.r) continue;
        const mine = p.a === id ? p.r : -p.r, opp = at.get(p.a === id ? p.b : p.a);
        if (opp === undefined) continue;
        const s = mine > 0 ? 1 : -1;
        const q = terms(s * (x - opp) / NOISE, Math.abs(mine) === 2, CLEAR / NOISE);
        g += s * q.g / NOISE; h += q.h / (NOISE * NOISE);
      }
      const d = g / h; x += Math.max(-8, Math.min(8, d));
      if (Math.abs(d) < 0.001) break;
    }
    const used = new Set(picks.filter(p => !p.del).map(p => p.a === id ? p.b : p.a));
    let opponent = null, gap = Infinity;
    for (const o of others) if (!used.has(o.id) && o.id !== id && Math.abs(o.score - x) < gap) { gap = Math.abs(o.score - x); opponent = o.id; }
    return { score: x, sd: Math.sqrt(1 / h), opponent };
  }

  const tidy = s => Math.round(Math.max(1, Math.min(100, s)) * 100) / 100;

  /* Fitted scores put back on the site's scale: same average and same spread as
     the gut ratings, with the top squeezed only if it would pass 99.5. */
  function publish(items, fitted) {
    const n = items.length, x = fitted.x;
    const mean = items.reduce((s, b) => s + b.prior, 0) / n;
    let s0 = 0, s1 = 0;
    items.forEach((b, i) => { s0 += (b.prior - mean) ** 2; s1 += (x[i] - mean) ** 2; });
    const k = s1 > 0 ? Math.sqrt(s0 / s1) : 1;
    const y = Array.from(x, v => mean + (v - mean) * k), top = Math.max(...y);
    return new Map(items.map((b, i) => [b.id,
      tidy(top > 99.5 && y[i] > 90 ? 90 + (y[i] - 90) * 9.5 / (top - 90) : y[i])]));
  }

  /* The exact score if it still matches the public rating. A rating edited by
     hand no longer matches, so the edit wins. */
  function exact(b) {
    return typeof b.score === 'number' && Math.round(b.score) === b.rating ? b.score : b.rating;
  }
  /* The rating a book started from, before any picks moved it. */
  function gut(b) {
    return typeof b.gut === 'number' && exact(b) === b.score ? b.gut : b.rating;
  }

  function mergePicks(...lists) {
    const m = new Map();
    for (const l of lists) for (const p of l || []) {
      const o = m.get(p.i);
      m.set(p.i, o && o.del ? o : p);
    }
    return [...m.values()].sort((p, q) => p.t - q.t);
  }

  const api = { fit, nextPair, place, publish, tidy, exact, gut, mergePicks, NOISE };
  if (typeof module !== 'undefined') module.exports = api; else root.RatingEngine = api;
})(typeof window !== 'undefined' ? window : globalThis);
