// Edge Board pricing math, shared by the page (window.EdgeEV) and the tests (require).
// Formulas (unchanged from the original UI):
//   fee:   Kalshi taker 0.07 × p × (1 − p) per contract when enabled; Polymarket p × pFee%
//   cost   c = p + fee          edge  q − c (dollars per $1 contract)
//   return (q − c) / c          Kelly (q − c) / (1 − c)
// q is the model's probability for that exact outcome. In three-way markets (soccer) each outcome is its
// own contract: q(home), q(draw), q(away) sum to 1, and nothing is derived as "1 − the other side".
(function (root) {
  'use strict';
  function fee(venue, p, s) {
    if (venue === 'kalshi') return s && s.kFee ? 0.07 * p * (1 - p) : 0;
    return p * ((s && Number(s.pFee)) || 0) / 100;
  }
  function price(p, q, venue, s) {
    const cost = p + fee(venue, p, s), ev = q - cost;
    return { p, q, cost, ev, roi: ev / cost, kelly: ev / (1 - cost) };
  }
  function outcomes(g) { return g.kind === 'three' ? ['home', 'draw', 'away'] : ['home', 'away']; }
  // Model probability for one outcome. Two-way models give home and away; three-way also give draw.
  function prob(model, side) {
    if (!model) return null;
    const v = model[side];
    return typeof v === 'number' && v >= 0 && v <= 1 ? v : null;
  }
  const api = { fee, price, outcomes, prob };
  if (typeof module === 'object' && module.exports) module.exports = api; else root.EdgeEV = api;
})(typeof self !== 'undefined' ? self : this);
