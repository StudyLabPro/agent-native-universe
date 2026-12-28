/** Cumulative burden and additional completions in the primary condition. */
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

export function costChart(report) {
  const { seedPairs, ticks, partial: { estimates } } = report;
  const x = (t) => 84 + 708 * t / ticks;
  const label = (v) => Number(v.toFixed(2));
  const series = [
    { scheme: "central", color: "#9c480d", dash: "8 4" },
    { scheme: "peer", color: "#006b74", dash: "none" },
  ];
  const differences = (scheme, key) => [
    { tick: 0, value: 0 },
    ...estimates[scheme].curve.map((p, i) => ({
      tick: p.tick, value: (p[key] - estimates.independent.curve[i][key]) / seedPairs,
    })),
  ];
  function plot(key, title, top) {
    const lines = series.map((s) => ({ ...s, points: differences(s.scheme, key) }));
    const values = lines.flatMap(({ points }) => points.map(({ value }) => value));
    const rough = (Math.max(...values) - Math.min(...values)) / 4 || 1;
    const unit = 10 ** Math.floor(Math.log10(rough));
    const step = unit * [1, 2, 2.5, 5, 10].find((n) => n * unit >= rough);
    const lo = Math.floor(Math.min(...values) / step);
    const hi = Math.ceil(Math.max(...values) / step) || (lo ? 0 : 1);
    const y = (v) => top + 174 * (hi - v / step) / (hi - lo);
    const parts = [
      `<text x="28" y="${top - 17}" font-weight="bold">${title}</text>`,
      `<rect x="${x(400)}" y="${top}" width="${x(ticks)-x(400)}" height="174" fill="#eef2f8"/>`,
    ];
    for (let i = lo; i <= hi; i++) {
      const v = label(step * i), at = label(y(v));
      parts.push(`<path d="M84 ${at}h708" stroke="${i === 0 ? "#687984" : "#d9e1e6"}"/>`,
        `<text x="74" y="${at + 5}" text-anchor="end" font-size="13">${v}</text>`);
    }
    for (const { color, dash, points } of lines) {
      const line = points.map((p) => label(x(p.tick)) + "," + label(y(p.value))).join(" ");
      parts.push(`<polyline points="${line}" fill="none" stroke="${color}" stroke-width="3" stroke-dasharray="${dash}"/>`);
    }
    for (let tick = 0; tick <= ticks; tick += 100) {
      parts.push(`<text x="${x(tick)}" y="${top+195}" font-size="13" text-anchor="middle">${tick}</text>`);
    }
    return parts.join("\n");
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="840" height="660" viewBox="0 0 840 660" role="img" aria-labelledby="title desc">
<title id="title">Scheduling under partial visibility</title>
<desc id="desc">Cumulative differences per seed relative to independent claiming. The shaded area starts when demand quadruples at tick 400.</desc>
<rect width="840" height="660" fill="white"/>
<g font-family="system-ui,sans-serif" font-size="16" fill="#142d40">
<text x="28" y="36" font-size="23" font-weight="bold">Partial visibility · ${seedPairs} paired worlds</text>
<text x="28" y="63">Mean cumulative difference per world relative to independent claiming</text>
<path d="M28 88h38" stroke="#006b74" stroke-width="3"/><text x="76" y="94">Peer forwarding</text>
<path d="M247 88h38" stroke="#9c480d" stroke-width="3" stroke-dasharray="8 4"/><text x="295" y="94">Central dispatch</text>
<rect x="548" y="78" width="26" height="16" fill="#eef2f8"/><text x="582" y="93">Fourfold task load</text>
${plot("messages", "Extra messages", 149)}
${plot("accepted", "Additional on-time completions", 405)}
<text x="438" y="635" text-anchor="middle">Logical tick</text>
</g>
</svg>`;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const file = new URL("./visibility-report.json", import.meta.url);
  console.log(costChart(JSON.parse(await readFile(file, "utf8"))));
}
