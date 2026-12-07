import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  CornerLeftUp,
  Maximize2,
  Unlink,
  ZoomIn,
  ZoomOut,
} from "lucide-react";

import { ErrorState } from "../../../components/hrms/ErrorState";
import { EmptyState } from "../../../components/ui/EmptyState";
import { LoadingSpinner } from "../../../components/ui/LoadingSpinner";
import { orgChartApi, HrmsApiError } from "../../../services/hrms";
import {
  buildForest,
  collapsibleIds,
  layoutForest,
  edgePath,
  initialsOf,
  ROW_H,
} from "./orgLayout";

/**
 * Org Chart.
 *
 * One request to `GET /hrms/org/tree`, which returns a FLAT list; the tree is
 * assembled client-side. No request per node, no per-node department or
 * employee lookup, no polling — the endpoint already carries every field a row
 * renders.
 *
 * ---------------------------------------------------------------------------
 * The server owns the truth; this only draws it
 * ---------------------------------------------------------------------------
 * Scope, cycle-breaking and dangling managers are all decided server-side and
 * arrive resolved. Nothing here recomputes who may be seen, and nothing invents
 * a relationship the payload does not state:
 *
 *   managerOutsideView  the person HAS a manager, who is not in this payload —
 *                       deleted, or outside the caller's scope. Rendering them
 *                       as top-level would read as "reports to nobody". They
 *                       are drawn as a root and labelled.
 *
 *   managerCycleBroken  the server cut one edge of a reporting cycle so nobody
 *                       vanished. The cut is shown rather than hidden.
 *
 * Collapsing hides a subtree FROM THE DRAWING. It is view state in this
 * component and nothing else: no request is made, no reporting line changes,
 * and the counts on a collapsed row come from the same payload.
 *
 * ---------------------------------------------------------------------------
 * A VERTICAL CHART, AND WHAT THAT CHANGES
 * ---------------------------------------------------------------------------
 * Every person is a full-width row, indented by how deep they sit; the geometry
 * and the reasoning are in orgLayout.js. Two consequences land here:
 *
 *   The chart is told the frame's width and lays itself out to fill it, rather
 *   than being laid out at a fixed size and then scaled to fit. That is what
 *   makes it genuinely responsive — resize the window and the rows re-flow at
 *   full legibility, instead of the whole drawing getting smaller.
 *
 *   Horizontal scrolling is gone by construction, not by being managed. There
 *   is nothing beside anything else to scroll to.
 *
 * Zoom, fit and drag-to-pan remain, and are now about HEIGHT: a 400-person
 * hierarchy is a long page, fit gives you its shape at a glance, and dragging
 * is faster than a scrollbar for crossing it. Scale is a CSS transform over a
 * finished layout — relaying out at a smaller row height would change what fits
 * on a line, which is not zooming, it is a different drawing.
 *
 * Rows stay inert on click: there is no employee profile behind this tab to
 * click through to.
 */

const STATUS_LABEL = {
  invited: "Invited",
  probation: "Probation",
  active: "Active",
  notice: "Notice",
  exited: "Exited",
};

const MIN_ZOOM = 0.3;
const MAX_ZOOM = 1.75;
const ZOOM_STEP = 0.15;

const clamp = (value, low, high) => Math.min(Math.max(value, low), high);

/**
 * One person, as a row.
 *
 * Presentational; every value is already resolved. A row has far more width to
 * spend than the old card did, so the fields sit along it — name and title at
 * the left where the eye lands, the classifying chips at the right where they
 * line up into columns down the page and can be scanned without reading a
 * single name.
 *
 * Fixed height, with the text truncating. A row that grew to fit a long name
 * would break the regular rhythm that makes a long list scannable, and that
 * rhythm is worth more than the tail of a job title. Every truncated value
 * carries its full text as a `title`, and the row's `aria-label` is the
 * complete, untruncated sentence.
 */
function OrgRow({ card, onToggle }) {
  const { node, left, top, width, childCount, hidden, collapsed } = card;

  const detail = [node.designation, node.departmentName].filter(Boolean).join(" · ");
  const label = [
    node.displayName,
    detail,
    node.status !== "active" ? STATUS_LABEL[node.status] ?? node.status : null,
    node.managerOutsideView ? "reports to someone not shown here" : null,
    node.managerCycleBroken ? "reporting line contains a cycle" : null,
    childCount > 0 ? `${childCount} direct report${childCount === 1 ? "" : "s"}` : null,
  ]
    .filter(Boolean)
    .join(", ");

  const status = node.status !== "active" ? STATUS_LABEL[node.status] ?? node.status : null;
  const statusTone =
    node.status === "probation" || node.status === "notice"
      ? "bg-warning-50 text-warning-600"
      : "bg-slate-100 text-slate-600";

  return (
    <div
      role="group"
      aria-label={label}
      style={{ left, top, width, height: ROW_H }}
      className="absolute flex items-center gap-2.5 rounded-lg border border-slate-200 bg-white px-2.5 shadow-sm transition-shadow hover:shadow-md"
    >
      {/*
        The expander leads the row, where a nested list has always put it, and
        where the connector arriving from the manager above lands. A person with
        no reports gets a spacer of the same width rather than nothing, so every
        avatar down the page stays on one vertical line — ragged avatars would
        make the indent, which is the only thing carrying the hierarchy, harder
        to read.
      */}
      {childCount > 0 ? (
        <button
          type="button"
          onClick={() => onToggle(node.id)}
          aria-expanded={!collapsed}
          aria-label={`${collapsed ? "Expand" : "Collapse"} ${node.displayName}'s reports`}
          title={
            collapsed
              ? `Show ${hidden} hidden ${hidden === 1 ? "person" : "people"}`
              : "Hide this team"
          }
          className="flex h-5 w-5 shrink-0 items-center justify-center rounded text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700 focus:outline-none focus:ring-2 focus:ring-primary-500"
        >
          {collapsed ? (
            <ChevronRight size={14} aria-hidden="true" />
          ) : (
            <ChevronDown size={14} aria-hidden="true" />
          )}
        </button>
      ) : (
        <span aria-hidden="true" className="h-5 w-5 shrink-0" />
      )}

      <span
        aria-hidden="true"
        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-primary-600 text-[11px] font-bold text-white"
      >
        {initialsOf(node.displayName)}
      </span>

      <span className="flex min-w-0 flex-1 flex-col">
        <span
          title={node.displayName}
          className="truncate text-[13px] font-semibold leading-tight text-slate-900"
        >
          {node.displayName}
        </span>
        {node.designation && (
          <span
            title={node.designation}
            className="truncate text-[11px] leading-tight text-slate-500"
          >
            {node.designation}
          </span>
        )}
      </span>

      {/*
        The right-hand chips, in priority order, every one `shrink-0` except the
        department.

        A flag — "manager not shown", "reporting loop" — is a statement about
        whether this part of the chart can be trusted, so it never gives way.
        The department is context, so it is the thing that truncates when the
        row runs out of room. Losing the end of "Engineering" costs nothing;
        losing the warning would leave a drawing that quietly misrepresents the
        hierarchy.
      */}
      <span className="flex shrink items-center gap-1.5 overflow-hidden text-[10px] leading-none">
        {node.managerOutsideView && (
          <span
            className="inline-flex shrink-0 items-center gap-0.5 font-medium text-slate-400"
            title="Their manager is outside what you can see"
          >
            <CornerLeftUp size={10} aria-hidden="true" />
            Manager not shown
          </span>
        )}

        {node.managerCycleBroken && (
          <span
            className="inline-flex shrink-0 items-center gap-0.5 font-medium text-error-600"
            title="The stored reporting line loops back on itself; one link was ignored so everyone stays visible"
          >
            <Unlink size={10} aria-hidden="true" />
            Reporting loop
          </span>
        )}

        {node.departmentName && (
          <span
            title={node.departmentName}
            className="truncate rounded bg-primary-50 px-1.5 py-0.5 font-medium text-primary-600"
          >
            {node.departmentName}
          </span>
        )}

        {status && (
          <span className={`shrink-0 rounded px-1.5 py-0.5 font-medium ${statusTone}`}>
            {status}
          </span>
        )}
      </span>

      {/* A folded row states its own size, so a hidden team is never silent. */}
      {collapsed && (
        <span className="shrink-0 rounded-full bg-slate-100 px-1.5 py-0.5 text-[10px] font-bold tabular-nums text-slate-500">
          +{hidden}
        </span>
      )}
    </div>
  );
}

/** One toolbar button, so the six of them cannot drift apart. */
function ToolButton({ label, onClick, disabled, children }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      title={label}
      className="inline-flex h-7 items-center gap-1 rounded-md border border-slate-200 bg-white px-2 text-[11px] font-medium text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 disabled:opacity-40 disabled:pointer-events-none focus:outline-none focus:ring-2 focus:ring-primary-500"
    >
      {children}
    </button>
  );
}

export function OrgChartTab() {
  const [nodes, setNodes] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  /** Ids whose reports are hidden. View state only — see the note above. */
  const [collapsed, setCollapsed] = useState(() => new Set());
  /** 'fit' follows the frame; 'manual' holds whatever the buttons last set. */
  const [mode, setMode] = useState("fit");
  const [zoom, setZoom] = useState(1);
  const [dragging, setDragging] = useState(false);

  const scrollerRef = useRef(null);
  const panRef = useRef(null);
  /**
   * Did the gesture that is ending move the canvas?
   *
   * `pointerup` fires before `click`, so this is set in time for an expander to
   * refuse a click that was really the end of a drag. Without it, grabbing the
   * canvas at a point that happens to be over an expander, dragging across the
   * chart and letting go would fold the team — a destructive-looking surprise
   * at the end of a navigation gesture.
   */
  const draggedRef = useRef(false);
  const [viewport, setViewport] = useState({ w: 0, h: 0 });

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setNodes(await orgChartApi.tree());
    } catch (err) {
      setError(err instanceof HrmsApiError ? err : new HrmsApiError(err.message));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const forest = useMemo(() => buildForest(nodes), [nodes]);
  const foldable = useMemo(() => collapsibleIds(forest.roots), [forest]);

  /**
   * The frame's inner size.
   *
   * Feeds the LAYOUT, not just the fit scale — this is the whole of how the
   * chart adjusts to the available screen width. Guarded because jsdom has no
   * ResizeObserver, and remeasured on window resize as well: collapsing the
   * sidebar changes this element's width without the window ever firing a
   * resize of its own.
   */
  useEffect(() => {
    const el = scrollerRef.current;
    if (!el) return undefined;

    const measure = () => setViewport({ w: el.clientWidth, h: el.clientHeight });
    measure();

    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
    observer?.observe(el);
    window.addEventListener("resize", measure);

    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [loading, error, nodes.length]);

  const { cards, edges, width, height } = useMemo(
    () =>
      layoutForest(forest.roots, {
        collapsed,
        // `undefined` rather than 0 before anything has been measured, so the
        // layout uses its own default instead of laying out at zero width.
        width: viewport.w || undefined,
      }),
    [forest, collapsed, viewport.w],
  );

  /**
   * NEVER SCALES UP. The layout already fills the frame's width, so there is
   * nothing to gain horizontally; magnifying a short chart to fill the height
   * would just make it a cartoon. Fit means "make it all visible", and when it
   * already is, fit is 100%.
   */
  const fitScale = useMemo(() => {
    if (!height || !viewport.h) return 1;
    return clamp(viewport.h / height, MIN_ZOOM, 1);
  }, [height, viewport.h]);

  const scale = mode === "fit" ? fitScale : zoom;

  const step = (direction) => {
    setZoom(clamp(Math.round((scale + direction * ZOOM_STEP) * 100) / 100, MIN_ZOOM, MAX_ZOOM));
    setMode("manual");
  };

  const toggle = useCallback((id) => {
    if (draggedRef.current) return;
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  /**
   * Drag to pan, by moving the scroll position rather than the content.
   *
   * Scrolling the frame keeps the scrollbar, the wheel and keyboard scrolling
   * all working and all agreeing with each other; translating the canvas
   * instead would mean reimplementing bounds, and a chart you can drag off into
   * empty space is a chart people get lost in.
   *
   * The 4px threshold is what keeps a CLICK a click: an expander and a stray
   * 1px mouse wobble must not count as a drag.
   */
  const onPointerDown = (event) => {
    if (event.button !== 0) return;
    const el = scrollerRef.current;
    if (!el) return;
    draggedRef.current = false;
    panRef.current = {
      x: event.clientX,
      y: event.clientY,
      left: el.scrollLeft,
      top: el.scrollTop,
      active: false,
      pointerId: event.pointerId,
    };
  };

  const onPointerMove = (event) => {
    const pan = panRef.current;
    const el = scrollerRef.current;
    if (!pan || !el) return;

    const dx = event.clientX - pan.x;
    const dy = event.clientY - pan.y;
    if (!pan.active && Math.hypot(dx, dy) < 4) return;

    if (!pan.active) {
      pan.active = true;
      setDragging(true);
      el.setPointerCapture?.(pan.pointerId);
    }
    el.scrollLeft = pan.left - dx;
    el.scrollTop = pan.top - dy;
  };

  const endPan = () => {
    const pan = panRef.current;
    if (pan?.active) scrollerRef.current?.releasePointerCapture?.(pan.pointerId);
    // Read by the expander's click, which fires straight after this.
    draggedRef.current = Boolean(pan?.active);
    panRef.current = null;
    setDragging(false);
  };

  if (loading) {
    return (
      <div className="flex min-h-[260px] items-center justify-center">
        <LoadingSpinner />
      </div>
    );
  }

  if (error) {
    // A 403 is NOT an empty organisation, and must never be shown as one.
    return (
      <ErrorState
        variant={error.isForbidden ? "forbidden" : error.isNotImplemented ? "unavailable" : "error"}
        description={
          error.isForbidden
            ? "Viewing the reporting hierarchy needs org-wide access or a team of your own."
            : error.message
        }
        onRetry={error.isForbidden ? undefined : load}
      />
    );
  }

  if (nodes.length === 0) {
    return (
      <EmptyState
        title="No hierarchy to show"
        description="No employee records are visible to you yet, so there is no reporting structure to draw."
      />
    );
  }

  return (
    <div className="flex flex-col gap-3">
      <p className="text-xs text-slate-500">
        Reporting lines come from each employee&apos;s manager. Everyone you can see is drawn, one
        per row, indented under the person they report to; people whose manager is outside your
        view appear at the top level.
      </p>

      {forest.detached > 0 && (
        <p className="text-xs font-medium text-error-600">
          {forest.detached} employee{forest.detached === 1 ? "" : "s"} could not be placed under a
          manager and {forest.detached === 1 ? "is" : "are"} shown at the top level.
        </p>
      )}

      <div className="overflow-hidden rounded-xl border border-slate-200 bg-slate-50">
        <div className="flex flex-wrap items-center gap-1.5 border-b border-slate-200 bg-white px-2 py-1.5">
          <ToolButton label="Zoom out" onClick={() => step(-1)} disabled={scale <= MIN_ZOOM}>
            <ZoomOut size={13} aria-hidden="true" />
          </ToolButton>

          {/* `aria-live` so a screen-reader hears the result of pressing a zoom
              button, which is otherwise a purely visual change. */}
          <span
            aria-live="polite"
            className="min-w-[46px] text-center text-[11px] font-semibold tabular-nums text-slate-600"
          >
            {Math.round(scale * 100)}%
          </span>

          <ToolButton label="Zoom in" onClick={() => step(1)} disabled={scale >= MAX_ZOOM}>
            <ZoomIn size={13} aria-hidden="true" />
          </ToolButton>

          <ToolButton label="Fit to screen" onClick={() => setMode("fit")}>
            <Maximize2 size={13} aria-hidden="true" />
            Fit
          </ToolButton>

          <span aria-hidden="true" className="mx-0.5 h-4 w-px bg-slate-200" />

          <ToolButton
            label="Collapse all teams"
            onClick={() => setCollapsed(new Set(foldable))}
            disabled={foldable.length === 0 || collapsed.size === foldable.length}
          >
            <ChevronsDownUp size={13} aria-hidden="true" />
            Collapse all
          </ToolButton>

          <ToolButton
            label="Expand all teams"
            onClick={() => setCollapsed(new Set())}
            disabled={collapsed.size === 0}
          >
            <ChevronsUpDown size={13} aria-hidden="true" />
            Expand all
          </ToolButton>

          <span className="ml-auto pr-1 text-[11px] text-slate-400">
            {nodes.length} {nodes.length === 1 ? "person" : "people"}
            {collapsed.size > 0 && ` · ${cards.length} shown`}
          </span>
        </div>

        {/*
          The frame is a fixed, viewport-relative height rather than growing
          with the chart. A 400-person hierarchy on an unbounded canvas pushes
          the page's own scrollbar to a length where the thumb is a few pixels
          high, and the toolbar scrolls away with it — exactly when the controls
          are most needed.
        */}
        <div
          ref={scrollerRef}
          tabIndex={0}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={endPan}
          onPointerCancel={endPan}
          className={`relative h-[62vh] max-h-[720px] min-h-[360px] overflow-auto focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary-500 ${
            dragging ? "cursor-grabbing select-none" : "cursor-grab"
          }`}
        >
          {/* The outer box carries the SCALED size, so the scrollbar describes
              what is actually on screen. The inner box keeps the layout's own
              coordinates and is scaled as a whole, which is what makes zoom a
              transform rather than a relayout. */}
          <div style={{ width: width * scale, height: height * scale }} className="relative">
            <div
              style={{ width, height, transform: `scale(${scale})`, transformOrigin: "top left" }}
              className="relative"
            >
              {/*
                `data-org-edges` so a test can count connectors without also
                counting the paths inside every icon on the page.

                `currentColor` rather than a `stroke-*` utility: the portal's
                dark theme is a remap of the neutral BACKGROUND and TEXT
                utilities (see index.css) and does not cover stroke colours — a
                hard-coded stroke-slate-300 stayed light grey and glared on the
                dark canvas. Taking the colour from `text-slate-300` puts the
                connectors inside the theme with everything else.
              */}
              <svg
                aria-hidden="true"
                data-org-edges=""
                width={width}
                height={height}
                className="pointer-events-none absolute inset-0 overflow-visible text-slate-300"
              >
                {edges.map((edge) => (
                  <path
                    key={edge.key}
                    d={edgePath(edge)}
                    fill="none"
                    stroke="currentColor"
                    strokeWidth={1.5}
                    strokeLinecap="round"
                  />
                ))}
              </svg>

              {cards.map((card) => (
                <OrgRow key={card.node.id} card={card} onToggle={toggle} />
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

export default OrgChartTab;
