// scenegraph-to-html.mjs
import fs from 'node:fs/promises';
import path from 'node:path';
import * as vega from 'vega';
import { JSDOM } from 'jsdom';
import * as d3 from 'd3';

const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(name);
  return i >= 0 ? args.splice(i, 2)[1] : dflt;
};
const bg = opt('--bg', '#D6D6D6');     // page background; the chart text is white
const pad = Number(opt('--pad', 5));
const [input, outDir = 'charts-html'] = args;
if (!input) {
  console.error('Usage: node scenegraph-to-html.mjs <file-or-dir> [outDir] [--bg color] [--pad px]');
  process.exit(1);
}

// Conservative bounds estimate: group offsets accumulate, text size is approximated.
function measure(mark, ox, oy, b) {
  const ext = (x, y) => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    b.x0 = Math.min(b.x0, x); b.x1 = Math.max(b.x1, x);
    b.y0 = Math.min(b.y0, y); b.y1 = Math.max(b.y1, y);
  };
  for (const item of mark.items ?? []) {
    if (mark.marktype === 'group') {
      const gx = ox + (item.x ?? 0), gy = oy + (item.y ?? 0);
      ext(gx, gy);
      ext(gx + (item.width ?? 0), gy + (item.height ?? 0));
      (item.items ?? []).forEach(m => measure(m, gx, gy, b));
    } else if (mark.marktype === 'text') {
      const x = ox + (item.x ?? 0), y = oy + (item.y ?? 0);
      const fs = item.fontSize ?? 11;
      const lines = Array.isArray(item.text) ? item.text : [String(item.text ?? '')];
      const w = Math.max(...lines.map(l => l.length)) * fs * 0.6;
      const h = lines.length * fs * 1.2;
      if (item.angle) {            // rotated: be generous in both directions
        ext(x - h, y - w / 2); ext(x + h, y + w / 2);
      } else {
        const left = item.align === 'center' ? x - w / 2 : item.align === 'right' ? x - w : x;
        const top = item.baseline === 'middle' ? y - h / 2 : item.baseline === 'bottom' ? y - h : y;
        ext(left, top); ext(left + w, top + h);
      }
    } else {
      const x = ox + (item.x ?? 0), y = oy + (item.y ?? 0);
      ext(x, y);
      ext(x + (item.width ?? 0), y + (item.height ?? 0));
      if (item.x2 != null) ext(ox + item.x2, y);
      if (item.y2 != null) ext(x, oy + item.y2);
    }
  }
}

function toSVG(json) {
  const root = json.scenegraph ?? json;           // tolerate a wrapper object
  const scene = vega.sceneFromJSON(JSON.stringify(root));
  const b = { x0: 0, y0: 0, x1: 0, y1: 0 };
  measure(root, 0, 0, b);
  const w = Math.ceil(b.x1 - b.x0 + 2 * pad);
  const h = Math.ceil(b.y1 - b.y0 + 2 * pad);
  return new vega.SVGStringRenderer(vega.loader())
    .initialize(null, w, h, [pad - b.x0, pad - b.y0])
    .render(scene)
    .svg();
}

function fixupD3(document) {
  // rebuild line marks
  const lineGroup = d3.select(document).select('.mark-line');
  console.log(lineGroup);
  if (!lineGroup.empty()) {
    const linePath = lineGroup.select('path');
    const pathString = linePath.attr('d');
    const strokeWidth = linePath.attr('stroke-width');
    const stroke = linePath.attr('stroke');

    const subPathVertexStrings = pathString.slice(1).split('L');

    const replacementSubPathStrings = [];
    for (let i = 0; i < subPathVertexStrings.length - 1; i++) {
      replacementSubPathStrings.push(`M${subPathVertexStrings[i]}L${subPathVertexStrings[i + 1]}`);
    }

    lineGroup.selectAll("path")
      .data(replacementSubPathStrings)
      .join("path")
      .attr("d", d => d)
      .attr("stroke-width", strokeWidth)
      .attr("stroke", stroke)
      .attr("aria-label", null)
      .attr("role", null)
      .attr("aria-roledescription", null);

    // Add circles where the actual data points would be. Currently they're
    //  added to the same group "lineGroup" that contains the line segments,
    //  but we could put them in a separate group if desired.
    lineGroup.selectAll("circle")
      .data(subPathVertexStrings.map((T) => T.split(',')))
      .join("circle")
      .attr("cx", d => Number(d[0]))
      .attr("cy", d => Number(d[1]))
      .attr("r", 3)
      .attr("fill", "#3af");
  }

  // rebuild area marks
  const areaGroup = d3.select('.mark-area');
  if (!areaGroup.empty()) {
    const areaPath = areaGroup.select('path');
    const areaPathString = areaPath.attr('d');
    const areaFill = areaPath.attr('fill');
    const areaOpacity = areaPath.attr('opacity');

    const areaVertexStrings = areaPathString.slice(1, -1).split('L');
    console.log(areaVertexStrings);
    const zeroYValue = Number(areaVertexStrings.at(-1).split(',')[1]);
    console.log(zeroYValue);

    const replacementSubPathAreaStrings = [];
    for (let i = 0; i < areaVertexStrings.length - 1; i++) {
      const start = areaVertexStrings.at(i).split(',');
      const end = areaVertexStrings.at(i + 1).split(',');
      const xStart = Number(start.at(0));
      const xEnd = Number(end.at(0));
      if (xEnd <= xStart) {
        continue;
      }
      // Construct four points
      const third = `${xEnd},${zeroYValue}`;
      const fourth = `${xStart},${zeroYValue}`;
      replacementSubPathAreaStrings.push(`M${start}L${end}L${third}L${fourth}Z`);
    }

    areaGroup.selectAll("path")
      .data(replacementSubPathAreaStrings)
      .join("path")
      .attr("d", d => d)
      .attr("fill", areaFill)
      .attr("opacity", areaOpacity)
      .attr("aria-label", null)
      .attr("role", null)
      .attr("aria-roledescription", null);
  }
}

const page = (title, svg) => `<!DOCTYPE html>
<html>
<head><meta charset="utf-8"><title>${title}</title>
<style>body { background: ${bg}; margin: 1rem; }</style></head>
<body>
${svg}
</body>
</html>
`;

const isDir = (await fs.stat(input)).isDirectory();
const files = isDir
  ? (await fs.readdir(input)).filter(f => f.endsWith('.json')).map(f => path.join(input, f))
  : [input];

await fs.mkdir(outDir, { recursive: true });
for (const file of files) {
  try {
    const svg = toSVG(JSON.parse(await fs.readFile(file, 'utf8')));
    const name = path.basename(file, '.json') + '.html';
    const { document } = new JSDOM(page(name, svg));

    fixupD3(document);

    await fs.writeFile(path.join(outDir, name), page(name, svg));
    console.log(`ok    ${file} -> ${path.join(outDir, name)}`);
  } catch (err) {
    console.error(`FAIL  ${file}: ${err.message}`);
  }
}