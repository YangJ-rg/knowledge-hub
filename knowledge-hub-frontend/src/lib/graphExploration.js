export const graphRootId = 'knowledge-hub-root';

export function graphEdgeKey(link) {
  return JSON.stringify([link.source, link.target, link.type, link.label, link.evidence?.id]);
}

export function graphNodeKey(node) {
  return JSON.stringify([node.id, node.name, node.type, node.rawType]);
}

export function oneHop(graph, id) {
  const nodes = new Set([id]);
  const links = graph.links.filter((link) => link.source === id || link.target === id);
  for (const link of links) {
    nodes.add(link.source);
    nodes.add(link.target);
  }
  return { nodes: graph.nodes.filter((node) => nodes.has(node.id)), links };
}

export function shortestGraphPath(links, start, end) {
  const outgoing = new Map();
  for (const link of links) {
    // The synthetic root only groups managed records and cannot establish a path.
    if (link.source === graphRootId || link.target === graphRootId) continue;
    if (!outgoing.has(link.source)) outgoing.set(link.source, []);
    outgoing.get(link.source).push(link);
  }
  const queue = [start];
  const previous = new Map([[start, null]]);
  for (let index = 0; index < queue.length && !previous.has(end); index++) {
    for (const link of outgoing.get(queue[index]) || []) {
      if (previous.has(link.target)) continue;
      previous.set(link.target, link);
      queue.push(link.target);
    }
  }
  if (!previous.has(end)) return [];
  const path = [];
  for (let step = previous.get(end); step; step = previous.get(step.source)) path.push(step);
  return path.reverse();
}

export function downloadGraphImage(format, { width, height, nodes, links, scope }) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  const canvas = document.createElement('canvas');
  let context;
  if (format === 'png') {
    const ratio = Math.min(2, 4096 / Math.max(width, height));
    canvas.width = Math.ceil(width * ratio);
    canvas.height = Math.ceil(height * ratio);
    context = canvas.getContext('2d');
    if (!context) throw new Error('Canvas is unavailable');
    context.scale(ratio, ratio);
  }
  function append(tag, attributes, content) {
    const element = document.createElementNS(ns, tag);
    for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
    if (content) element.textContent = content;
    svg.append(element);
  }
  function label(text, x, y, size, color) {
    if (context) {
      context.fillStyle = color;
      context.textAlign = 'center';
      context.font = `${size}px system-ui, sans-serif`;
      context.fillText(text, x, y);
    } else {
      append('text', { x, y, fill: color, 'font-size': size, 'text-anchor': 'middle', 'font-family': 'system-ui, sans-serif' }, text);
    }
  }
  if (context) {
    context.fillStyle = '#fff';
    context.fillRect(0, 0, width, height);
  } else {
    svg.setAttribute('width', width);
    svg.setAttribute('height', height);
    svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
    svg.setAttribute('overflow', 'hidden');
    append('title', {}, scope);
    append('rect', { width, height, fill: '#fff' });
  }
  const radii = new Map(nodes.map(({ point, radius }) => [point, radius]));
  for (const { source, target, text, color, width: weight, opacity } of links) {
    const [x1, y1] = source;
    const [x2, y2] = target;
    const distance = Math.hypot(x2 - x1, y2 - y1);
    const radius = radii.get(target);
    const shorten = Math.min(radius, distance / 2);
    const angle = Math.atan2(y2 - y1, x2 - x1);
    const dx = Math.cos(angle);
    const dy = Math.sin(angle);
    const tip = [x2 - dx * shorten, y2 - dy * shorten];
    const head = [tip, [tip[0] - dx * 8 - dy * 4, tip[1] - dy * 8 + dx * 4],
      [tip[0] - dx * 8 + dy * 4, tip[1] - dy * 8 - dx * 4]];
    if (context) {
      context.globalAlpha = opacity;
      context.beginPath();
      if (distance) {
        context.moveTo(x1, y1);
        context.lineTo(...tip);
      } else context.arc(x1, y1 - radius, radius, 0, Math.PI * 2);
      context.strokeStyle = color;
      context.lineWidth = weight;
      context.stroke();
      if (distance) {
        context.beginPath();
        context.moveTo(...head[0]);
        context.lineTo(...head[1]);
        context.lineTo(...head[2]);
        context.fillStyle = color;
        context.fill();
      }
      context.globalAlpha = 1;
    } else if (distance) {
      append('line', { x1, y1, x2: tip[0], y2: tip[1], stroke: color, 'stroke-width': weight, opacity });
      append('polygon', { points: head.map((point) => point.join(',')).join(' '), fill: color, opacity });
    } else {
      append('circle', { cx: x1, cy: y1 - radius, r: radius, fill: 'none', stroke: color, 'stroke-width': weight, opacity });
    }
    if (text) label(text, (x1 + x2) / 2, (y1 + y2) / 2 - 3, 11, '#475467');
  }
  for (const { point: [x, y], text, color, outline, radius, opacity } of nodes) {
    if (context) {
      context.globalAlpha = opacity;
      context.beginPath();
      context.arc(x, y, radius, 0, Math.PI * 2);
      context.fillStyle = color;
      context.fill();
      context.strokeStyle = outline;
      context.lineWidth = 2;
      context.stroke();
      context.globalAlpha = 1;
    } else {
      append('circle', { cx: x, cy: y, r: radius, fill: color, stroke: outline, 'stroke-width': 2, opacity });
    }
    if (text) label(text, x, y + radius + 14, 12, '#344054');
  }
  const imageUrl = context ? canvas.toDataURL('image/png') : URL.createObjectURL(new Blob(
    [new XMLSerializer().serializeToString(svg)], { type: 'image/svg+xml;charset=utf-8' },
  ));
  const anchor = document.createElement('a');
  anchor.href = imageUrl;
  anchor.download = `knowledge-graph-${Date.now()}.${format}`;
  anchor.click();
  if (!context) setTimeout(() => URL.revokeObjectURL(imageUrl), 1000);
}
