/**
 * Org chart layout — an INDENTED VERTICAL TREE.
 *
 * Pure functions, so the geometry can be tested without rendering anything.
 * Coordinates are in pixels, origin top-left, with the canvas padding already
 * added by `layoutForest`.
 *
 * ---------------------------------------------------------------------------
 * ONE PERSON PER ROW. NOTHING IS EVER PLACED BESIDE ANYTHING ELSE.
 * ---------------------------------------------------------------------------
 * The chart used to be drawn the conventional way — a parent centred over a
 * row of its children — and that shape is the reason it could not be used. The
 * width of a centred tree is set by its WIDEST GENERATION, so it grows with
 * headcount and nothing ever gives the width back: a manager with fourteen
 * reports costs about 2,700px on a canvas the browser gives roughly 1,100. The
 * chart was three screens across at its first generation, and no amount of
 * scrolling let anyone see a manager and their last report at the same time.
 *
 * Softening that — tighter cards, folding teams away, listing only the WIDE
 * teams downward — reduced the problem without removing it, because the shape
 * was still fundamentally horizontal.
 *
 * So the shape is gone. Every person, at every level, gets their own row, and
 * depth is expressed as INDENT rather than as a new column:
 *
 *     width  = PAD*2 + maxDepth*INDENT + (the card)
 *     height = one row per visible person
 *
 * Width now depends on DEPTH, not on headcount — and depth is bounded by how
 * many management layers a company has, which is single digits. A 40-person
 * team and a 4-person team are exactly the same width. Headcount goes into
 * height, where scrolling is natural and nobody loses their place.
 *
 * ---------------------------------------------------------------------------
 * The cards are fluid
 * ---------------------------------------------------------------------------
 * Because there is only ever one card on a row, a card can take the width it is
 * given rather than a width chosen in advance. `layoutForest` is told how wide
 * the frame is and sizes every card to reach a common right-hand edge, so the
 * chart genuinely adjusts to the available screen width instead of being
 * scaled to fit one. Deeper rows are narrower by exactly their indent, which is
 * what makes the nesting readable without a single connector being needed to
 * see it.
 *
 * Zoom and pan live in the component: they are a transform over a finished
 * layout, and baking a scale in here would make every number below depend on
 * the size of somebody's browser window.
 */

// ── The grid ────────────────────────────────────────────────────────────────
/** A row's height, and the gap between consecutive rows. */
export const ROW_H = 58;
export const ROW_GAP = 8;
/** One level of nesting. */
export const INDENT = 26;
/** Canvas margin, so the outermost cards are not flush against the frame. */
export const PAD = 16;
/**
 * The narrowest a card may become.
 *
 * A deep branch in a narrow frame would otherwise indent its way down to
 * nothing. Below this the canvas is allowed to be wider than the frame and
 * scroll, which is the lesser evil — an unreadable 60px card is not a card.
 */
export const MIN_CARD_W = 248;
/** What the layout assumes when nobody has measured a frame yet. */
export const DEFAULT_CANVAS_W = 720;
/**
 * Where a parent's guide line runs inside its indent step. Half of INDENT, so
 * the line sits midway between a parent's left edge and its children's.
 */
export const GUIDE_X = 13;

/**
 * Group the flat list into trees.
 *
 * ---------------------------------------------------------------------------
 * Nothing is ever dropped
 * ---------------------------------------------------------------------------
 * The reference does `if (map.has(managerId)) attach; else roots.push(node)`.
 * That looks total, and is not: if the data ever contained a cycle, every node
 * in it would find a parent, none would be pushed as a root, and the whole
 * group would vanish from the chart — hiding precisely the people whose data is
 * broken.
 *
 * Our server breaks cycles before sending (`managerCycleBroken`), so this
 * should never fire. It is still handled, because "should never happen" is a
 * poor reason for people to disappear from an org chart. Anything unreachable
 * after the first pass is promoted to a root and marked `detached`.
 *
 * @param {object[]} nodes flat nodes from GET /hrms/org/tree
 * @returns {{ roots: object[], detached: number }}
 */
export function buildForest(nodes = []) {
  const byId = new Map(nodes.map((n) => [n.id, { ...n, children: [] }]));
  const roots = [];

  for (const node of nodes) {
    const self = byId.get(node.id);
    const parent = node.reportingManagerId ? byId.get(node.reportingManagerId) : null;
    if (parent && parent !== self) parent.children.push(self);
    else roots.push(self);
  }

  // Everything reachable from a root. Whatever is left was in a cycle.
  const seen = new Set();
  const stack = [...roots];
  while (stack.length > 0) {
    const node = stack.pop();
    if (seen.has(node.id)) continue;
    seen.add(node.id);
    stack.push(...node.children);
  }

  let detached = 0;
  for (const node of byId.values()) {
    if (seen.has(node.id)) continue;

    // Promoting alone is not enough: the ring would still be a ring, and
    // laying it out would recurse forever. Cut the incoming edge first, which
    // turns the cycle into a chain hanging off this node.
    const parent = node.reportingManagerId ? byId.get(node.reportingManagerId) : null;
    if (parent) parent.children = parent.children.filter((child) => child !== node);

    node.detached = true;
    roots.push(node);
    detached += 1;

    // Claim the subtree that just became reachable, so the rest of the ring is
    // not promoted node by node.
    const stack2 = [node];
    while (stack2.length > 0) {
      const current = stack2.pop();
      if (seen.has(current.id)) continue;
      seen.add(current.id);
      stack2.push(...current.children);
    }
  }

  return { roots, detached };
}

/**
 * How many people sit under this node, at any depth.
 *
 * What a collapsed node has to report. "3 reports" would be a lie about a
 * manager of three who each manage four — the thing being hidden is twelve
 * people, and the badge says so.
 */
export function descendantCount(node) {
  let total = 0;
  const stack = [...(node.children || [])];
  while (stack.length > 0) {
    const current = stack.pop();
    total += 1;
    stack.push(...(current.children || []));
  }
  return total;
}

/** Every id that has reports — what Collapse all / Expand all operate on. */
export function collapsibleIds(roots = []) {
  const ids = [];
  const stack = [...roots];
  while (stack.length > 0) {
    const node = stack.pop();
    if (node.children?.length) {
      ids.push(node.id);
      stack.push(...node.children);
    }
  }
  return ids;
}

/**
 * The visible people, in reading order, each with its depth.
 *
 * Pre-order: a manager, then everyone under them, then the next manager. That
 * is the order the rows appear on screen, so "the row below" and "the next
 * person in the list" are the same thing — which is what makes the chart
 * navigable by scrolling and by keyboard without a second mental model.
 *
 * A collapsed node contributes itself and NONE of its subtree. That is the
 * whole mechanism by which folding buys back height.
 */
function walk(roots, collapsed) {
  const rows = [];
  const visit = (node, depth) => {
    rows.push({ node, depth });
    if (collapsed.has(node.id)) return;
    for (const child of node.children) visit(child, depth + 1);
  };
  for (const root of roots) visit(root, 0);
  return rows;
}

/**
 * Lay the forest out as one vertical list.
 *
 * @param {object[]} roots from `buildForest`
 * @param {{ collapsed?: Set<string>, width?: number }} options
 *   `width` is the frame's inner width; cards are sized to fill it.
 * @returns {{ cards: object[], edges: object[], width: number, height: number }}
 *   coordinates already include the canvas padding, so a caller can position
 *   directly.
 */
export function layoutForest(roots = [], { collapsed = new Set(), width = DEFAULT_CANVAS_W } = {}) {
  if (roots.length === 0) return { cards: [], edges: [], width: 0, height: 0 };

  const rows = walk(roots, collapsed);
  const maxDepth = Math.max(...rows.map((r) => r.depth));

  /*
   * The canvas is the frame's width, unless the deepest row could not keep a
   * readable card inside it — then it is as wide as that row needs and the
   * frame scrolls. Computed from maxDepth rather than per row, so every card
   * ends at the SAME right-hand edge: a ragged right margin reads as rows of
   * differing importance, which is not what an indent means.
   */
  const needed = PAD * 2 + maxDepth * INDENT + MIN_CARD_W;
  const canvasW = Math.max(width, needed);
  const rightEdge = canvasW - PAD;

  const topOf = (index) => PAD + index * (ROW_H + ROW_GAP);
  const leftOf = (depth) => PAD + depth * INDENT;

  const cards = rows.map(({ node, depth }, index) => ({
    node,
    depth,
    left: leftOf(depth),
    top: topOf(index),
    width: rightEdge - leftOf(depth),
    childCount: node.children?.length ?? 0,
    hidden: collapsed.has(node.id) ? descendantCount(node) : 0,
    collapsed: collapsed.has(node.id),
  }));

  /*
   * One connector per manager link, drawn from the parent's guide line to the
   * child's left edge.
   *
   * Siblings each draw their own vertical run down the same guide, so the runs
   * overlap into what reads as a single spine with a tick for each report —
   * the shape a nested list has had since before there were screens. Drawing
   * the spine once and the ticks separately would be fewer pixels and a worse
   * contract: "one path per reporting line" is what makes a connector
   * countable, and a chart whose lines cannot be counted cannot be checked.
   */
  const indexOf = new Map(rows.map((row, index) => [row.node.id, index]));
  const edges = [];
  for (const { node, depth } of rows) {
    if (collapsed.has(node.id)) continue;
    const parentBottom = topOf(indexOf.get(node.id)) + ROW_H;
    const guideX = leftOf(depth) + GUIDE_X;
    for (const child of node.children) {
      const childIndex = indexOf.get(child.id);
      if (childIndex === undefined) continue;
      edges.push({
        key: `${node.id}-${child.id}`,
        guideX,
        fromY: parentBottom,
        toX: leftOf(depth + 1),
        toY: topOf(childIndex) + ROW_H / 2,
      });
    }
  }

  return {
    cards,
    edges,
    width: canvasW,
    height: topOf(rows.length - 1) + ROW_H + PAD,
  };
}

/**
 * The connector, as an SVG path: down the parent's guide, then a rounded turn
 * in to the child's left edge.
 *
 * Orthogonal rather than curved. A curve between two points that are almost
 * vertically aligned — which, in an indented tree, every connector is — renders
 * as a wobble rather than as a line, and a column of wobbles is noise. A right
 * angle with a small radius reads as structure.
 */
const R = 8;

export const edgePath = (e) => {
  const drop = e.toY - e.fromY;
  const run = e.toX - e.guideX;
  const r = Math.max(0, Math.min(R, drop, run));

  if (r === 0) return `M ${e.guideX} ${e.fromY} L ${e.toX} ${e.toY}`;

  return `M ${e.guideX} ${e.fromY}`
    + ` L ${e.guideX} ${e.toY - r}`
    + ` Q ${e.guideX} ${e.toY}, ${e.guideX + r} ${e.toY}`
    + ` L ${e.toX} ${e.toY}`;
};

/** Up to two initials, the reference's avatar fallback. */
export const initialsOf = (name) =>
  (name || "?")
    .split(" ")
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => word[0])
    .join("")
    .toUpperCase();

export default {
  buildForest, layoutForest, edgePath, initialsOf, descendantCount, collapsibleIds,
};
