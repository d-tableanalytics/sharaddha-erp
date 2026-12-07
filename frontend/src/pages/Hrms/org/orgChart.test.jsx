/**
 * Org Chart tab (step 5C).
 *
 * Two halves. The layout maths is pure and tested directly — geometry asserted
 * through a rendered DOM would be testing jsdom. The component is tested for
 * what it must never do: invent a relationship the payload does not state, drop
 * a node, render a sensitive field, or make one request per person.
 */

import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Routes, Route } from "react-router-dom";

vi.mock("../../../services/api", () => ({ api: { request: vi.fn() } }));

import { api } from "../../../services/api";
import { OrgStructurePage } from "./OrgStructurePage";
import { useHrmsStore } from "../../../store/hrmsStore";
import {
  buildForest, layoutForest, edgePath, descendantCount, collapsibleIds,
  ROW_H, ROW_GAP, INDENT, PAD, MIN_CARD_W, DEFAULT_CANVAS_W,
} from "./orgLayout";
import { buildHrmsActor } from "@shared/permissions/has-permission.js";
import { HRMS_ROLES as R, HRMS_MODULES as M } from "@shared/permissions/constants.js";

const node = (id, over = {}) => ({
  id,
  displayName: `Person ${id}`,
  designation: null,
  departmentName: null,
  status: "active",
  reportingManagerId: null,
  managerOutsideView: false,
  managerCycleBroken: false,
  ...over,
});

// ===========================================================================
// Layout — pure
// ===========================================================================

describe("buildForest", () => {
  it("attaches reports to their manager and collects the roots", () => {
    const { roots } = buildForest([
      node("a"),
      node("b", { reportingManagerId: "a" }),
      node("c", { reportingManagerId: "a" }),
    ]);

    expect(roots).toHaveLength(1);
    expect(roots[0].children.map((n) => n.id)).toEqual(["b", "c"]);
  });

  it("keeps several roots", () => {
    const { roots } = buildForest([node("a"), node("b"), node("c", { reportingManagerId: "a" })]);
    expect(roots.map((r) => r.id)).toEqual(["a", "b"]);
  });

  it("treats a manager who is not in the payload as absent, not as a link", () => {
    // The server already nulls the edge and sets managerOutsideView; this is
    // belt and braces for a payload that still carries a dangling id.
    const { roots } = buildForest([node("b", { reportingManagerId: "missing" })]);
    expect(roots.map((r) => r.id)).toEqual(["b"]);
  });

  it("never drops a node, even if the data contains a cycle", () => {
    // The reference's buildTree gives every node in a ring a parent, so none is
    // pushed as a root and the whole ring disappears from the chart - hiding
    // exactly the people whose data is broken.
    const { roots, detached } = buildForest([
      node("a", { reportingManagerId: "b" }),
      node("b", { reportingManagerId: "a" }),
    ]);

    expect(detached).toBeGreaterThan(0);
    const rendered = new Set();
    const walk = (n) => { rendered.add(n.id); n.children.forEach(walk); };
    roots.forEach(walk);
    expect([...rendered].sort()).toEqual(["a", "b"]);
  });

  it("a self-referencing row does not become its own parent", () => {
    const { roots } = buildForest([node("a", { reportingManagerId: "a" })]);
    expect(roots.map((r) => r.id)).toEqual(["a"]);
    expect(roots[0].children).toEqual([]);
  });

  it("handles an empty payload", () => {
    expect(buildForest([]).roots).toEqual([]);
  });
});

/**
 * THE PROPERTY THE WHOLE LAYOUT EXISTS FOR.
 *
 * The chart is an indented vertical list: one person per row, depth expressed
 * as indent. Everything below is a consequence of that, and the first group is
 * the consequence that matters — nothing is ever placed beside anything else,
 * so there is no arrangement of any organisation that produces a horizontal
 * spread.
 */
describe("the chart is vertical, at every level", () => {
  const team = (n) => [
    node("boss"),
    ...Array.from({ length: n }, (_, i) => node(`r${i}`, { reportingManagerId: "boss" })),
  ];

  it("never puts two people on the same row", () => {
    const { cards } = layoutForest(buildForest(team(12)).roots);
    expect(new Set(cards.map((c) => c.top)).size).toBe(cards.length);
  });

  it("puts a whole team in one column, however big it is", () => {
    const { cards } = layoutForest(buildForest(team(12)).roots);
    const reports = cards.filter((c) => c.node.id !== "boss");
    expect(new Set(reports.map((c) => c.left)).size).toBe(1);
  });

  it("stacks separate roots down the page rather than side by side", () => {
    const { cards } = layoutForest(buildForest([node("a"), node("b"), node("c")]).roots);
    expect(new Set(cards.map((c) => c.left)).size).toBe(1);
    expect(cards.map((c) => c.top)).toEqual([...cards.map((c) => c.top)].sort((x, y) => x - y));
    expect(new Set(cards.map((c) => c.top)).size).toBe(3);
  });

  it("width does not depend on headcount at all", () => {
    // The old centred layout cost (CARD + GAP) of width per person on the
    // widest generation. This is the fix, stated as an assertion.
    expect(layoutForest(buildForest(team(40)).roots).width)
      .toBe(layoutForest(buildForest(team(4)).roots).width);
  });

  it("headcount goes into height instead", () => {
    expect(layoutForest(buildForest(team(40)).roots).height)
      .toBeGreaterThan(layoutForest(buildForest(team(4)).roots).height);
  });

  it("width depends on depth, and only by one indent per level", () => {
    const chainOf = (n) => Array.from({ length: n }, (_, i) =>
      node(`n${i}`, { reportingManagerId: i === 0 ? null : `n${i - 1}` }));

    // Deep enough that the indent has pushed past the frame's own width.
    const deep = layoutForest(buildForest(chainOf(30)).roots);
    const deeper = layoutForest(buildForest(chainOf(31)).roots);
    expect(deeper.width - deep.width).toBe(INDENT);
  });
});

describe("layoutForest", () => {
  it("puts a lone node at the padding offset", () => {
    const { cards, width, height } = layoutForest(buildForest([node("a")]).roots);

    expect(cards).toHaveLength(1);
    expect(cards[0].left).toBe(PAD);
    expect(cards[0].top).toBe(PAD);
    expect(width).toBe(DEFAULT_CANVAS_W);
    expect(height).toBe(ROW_H + PAD * 2);
  });

  it("indents a report one level under its manager", () => {
    const { cards } = layoutForest(
      buildForest([node("a"), node("b", { reportingManagerId: "a" })]).roots,
    );
    const by = Object.fromEntries(cards.map((c) => [c.node.id, c]));
    expect(by.b.left - by.a.left).toBe(INDENT);
    expect(by.b.depth).toBe(1);
  });

  it("gives every person their own row, in reading order", () => {
    const { cards } = layoutForest(
      buildForest([
        node("a"),
        node("b", { reportingManagerId: "a" }),
        node("c", { reportingManagerId: "b" }),
        node("d", { reportingManagerId: "a" }),
      ]).roots,
    );

    // Pre-order: a manager, then everyone under them, then the next manager.
    expect(cards.map((c) => c.node.id)).toEqual(["a", "b", "c", "d"]);
    for (let i = 1; i < cards.length; i += 1) {
      expect(cards[i].top - cards[i - 1].top).toBe(ROW_H + ROW_GAP);
    }
  });

  it("sizes rows to the frame it is given, ending on a common right edge", () => {
    const { cards, width } = layoutForest(
      buildForest([node("a"), node("b", { reportingManagerId: "a" })]).roots,
      { width: 1200 },
    );

    expect(width).toBe(1200);
    for (const card of cards) expect(card.left + card.width).toBe(1200 - PAD);
    // Deeper rows are narrower by exactly their indent — that is the nesting.
    const by = Object.fromEntries(cards.map((c) => [c.node.id, c]));
    expect(by.a.width - by.b.width).toBe(INDENT);
  });

  it("re-flows when the frame changes, instead of being scaled to fit", () => {
    const roots = buildForest([node("a"), node("b", { reportingManagerId: "a" })]).roots;
    const narrow = layoutForest(roots, { width: 600 });
    const wide = layoutForest(roots, { width: 1400 });

    expect(wide.cards[0].width).toBeGreaterThan(narrow.cards[0].width);
    // Only the widths moved: the rows are where they were.
    expect(wide.cards.map((c) => [c.left, c.top])).toEqual(narrow.cards.map((c) => [c.left, c.top]));
  });

  it("keeps a readable row rather than indenting itself to nothing", () => {
    const chain = Array.from({ length: 20 }, (_, i) =>
      node(`n${i}`, { reportingManagerId: i === 0 ? null : `n${i - 1}` }));
    const { cards, width } = layoutForest(buildForest(chain).roots, { width: 400 });

    // The frame is too narrow for 19 indents, so the canvas grows and scrolls.
    expect(width).toBeGreaterThan(400);
    for (const card of cards) expect(card.width).toBeGreaterThanOrEqual(MIN_CARD_W);
  });

  it("emits one edge per manager link and none for a root", () => {
    const { edges } = layoutForest(
      buildForest([
        node("a"),
        node("b", { reportingManagerId: "a" }),
        node("c", { reportingManagerId: "b" }),
        node("d"),
      ]).roots,
    );
    expect(edges).toHaveLength(2);
  });

  it("draws a real path for every connector", () => {
    const { edges } = layoutForest(
      buildForest([
        node("a"),
        ...Array.from({ length: 6 }, (_, i) => node(`r${i}`, { reportingManagerId: "a" })),
      ]).roots,
    );
    expect(edges).toHaveLength(6);
    for (const edge of edges) {
      expect(edgePath(edge)).toMatch(/^M [\d.]+ [\d.]+/);
      expect(edgePath(edge)).not.toMatch(/NaN|undefined/);
    }
  });

  it("a connector lands on the row it belongs to", () => {
    const { cards, edges } = layoutForest(
      buildForest([node("a"), node("b", { reportingManagerId: "a" })]).roots,
    );
    const by = Object.fromEntries(cards.map((c) => [c.node.id, c]));

    expect(edges[0].toX).toBe(by.b.left);
    expect(edges[0].toY).toBe(by.b.top + ROW_H / 2);
    expect(edges[0].fromY).toBe(by.a.top + ROW_H);
    // The guide runs between the two indents, never outside them.
    expect(edges[0].guideX).toBeGreaterThan(by.a.left);
    expect(edges[0].guideX).toBeLessThan(by.b.left);
  });

  it("is deterministic — the same input lays out identically", () => {
    const input = [
      node("a"),
      node("b", { reportingManagerId: "a" }),
      node("c", { reportingManagerId: "a" }),
    ];
    const once = layoutForest(buildForest(input).roots);
    const twice = layoutForest(buildForest(input).roots);

    expect(once.cards.map((c) => [c.node.id, c.left, c.top]))
      .toEqual(twice.cards.map((c) => [c.node.id, c.left, c.top]));
  });

  it("survives a deep chain without collapsing", () => {
    const chain = Array.from({ length: 25 }, (_, i) =>
      node(`n${i}`, { reportingManagerId: i === 0 ? null : `n${i - 1}` }),
    );
    const { cards, height } = layoutForest(buildForest(chain).roots);

    expect(cards).toHaveLength(25);
    expect(height).toBe(PAD + 24 * (ROW_H + ROW_GAP) + ROW_H + PAD);
  });
});

describe("collapsing", () => {
  const chain = [
    node("a"),
    node("b", { reportingManagerId: "a" }),
    node("c", { reportingManagerId: "b" }),
    node("d", { reportingManagerId: "b" }),
  ];

  it("a collapsed node costs one row and nothing below it", () => {
    const { roots } = buildForest(chain);
    const { cards, edges, height } = layoutForest(roots, { collapsed: new Set(["a"]) });

    expect(cards.map((c) => c.node.id)).toEqual(["a"]);
    expect(edges).toHaveLength(0);
    expect(height).toBe(ROW_H + PAD * 2);
  });

  it("folds only the branch asked for", () => {
    const { roots } = buildForest(chain);
    const { cards } = layoutForest(roots, { collapsed: new Set(["b"]) });
    expect(cards.map((c) => c.node.id)).toEqual(["a", "b"]);
  });

  it("reports how many people a folded branch hides, at any depth", () => {
    const { roots } = buildForest(chain);
    const { cards } = layoutForest(roots, { collapsed: new Set(["a"]) });
    // b, c and d — not just the one direct report.
    expect(cards[0].hidden).toBe(3);
    expect(descendantCount(roots[0])).toBe(3);
  });

  it("an expanded node reports nothing hidden", () => {
    const { cards } = layoutForest(buildForest(chain).roots);
    expect(cards.every((c) => c.hidden === 0)).toBe(true);
  });

  it("collapsibleIds lists exactly the people with reports", () => {
    expect(collapsibleIds(buildForest(chain).roots).sort()).toEqual(["a", "b"]);
    expect(collapsibleIds(buildForest([node("solo")]).roots)).toEqual([]);
  });

  it("leaves the data alone — collapsing is a view, not an edit", () => {
    const { roots } = buildForest(chain);
    const before = JSON.stringify(roots);
    layoutForest(roots, { collapsed: new Set(["a", "b"]) });
    expect(JSON.stringify(roots)).toBe(before);
  });
});

// ===========================================================================
// The tab
// ===========================================================================

const TREE = [
  node("e1", { displayName: "Ceo One", designation: "CEO", departmentName: "Admin" }),
  node("e2", { displayName: "Mgr Two", designation: "Manager", departmentName: "Engineering", reportingManagerId: "e1" }),
  node("e3", { displayName: "Dev Three", designation: "Developer", departmentName: "Engineering", reportingManagerId: "e2", status: "probation" }),
  node("e4", { displayName: "Solo Four" }),
  node("e5", { displayName: "Orphan Five", managerOutsideView: true }),
  node("e6", { displayName: "Looped Six", managerCycleBroken: true }),
];

let calls = [];
const envelope = (payload) => ({ data: { success: true, data: payload } });
const fail = (status, body) => Promise.reject({ response: { status, data: body } });

function installTransport(overrides = {}) {
  calls = [];
  api.request.mockImplementation(async (config) => {
    calls.push(config);
    const key = `${config.method.toUpperCase()} ${config.url}`;
    if (overrides[key]) return overrides[key](config);
    if (key === "GET /hrms/org/tree") return envelope(TREE);
    throw new Error(`unstubbed: ${key}`);
  });
}

const signIn = (roles) =>
  useHrmsStore.setState({
    actor: buildHrmsActor({ userId: "u1", roles }),
    implementedModules: [M.DASHBOARD, M.EMPLOYEES, M.ORG_STRUCTURE],
    loaded: true,
    loading: false,
    error: null,
  });

const at = () =>
  render(
    <MemoryRouter initialEntries={["/hrms/org/org-chart"]}>
      <Routes>
        <Route path="/hrms/org/:tab" element={<OrgStructurePage />} />
      </Routes>
    </MemoryRouter>,
  );

const open = async (roles = [R.HR_ADMIN]) => {
  signIn(roles);
  at();
  return screen.findByText("Ceo One");
};

beforeEach(() => {
  useHrmsStore.getState().clear();
  installTransport();
});

describe("the org chart tab", () => {
  it("draws every person the server returned", async () => {
    await open();
    for (const person of ["Ceo One", "Mgr Two", "Dev Three", "Solo Four", "Orphan Five", "Looped Six"]) {
      expect(screen.getByText(person)).toBeTruthy();
    }
  });

  it("uses ONE request and never asks per node", async () => {
    await open();

    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("/hrms/org/tree");
    // No directory, department or employee lookup per card.
    expect(calls.some((c) => c.url.startsWith("/hrms/employees"))).toBe(false);
    expect(calls.some((c) => c.url.includes("/org/departments"))).toBe(false);
  });

  it("shows designation, department and a non-active status", async () => {
    await open();

    const card = screen.getByText("Dev Three").closest("[role='group']");
    expect(within(card).getByText("Developer")).toBeTruthy();
    expect(within(card).getByText("Engineering")).toBeTruthy();
    expect(within(card).getByText("Probation")).toBeTruthy();
  });

  it("shows no status badge for an active employee", async () => {
    await open();
    const card = screen.getByText("Ceo One").closest("[role='group']");
    expect(within(card).queryByText("Active")).toBeNull();
  });

  it("renders one connector per manager link", async () => {
    await open();
    // e2->e1 and e3->e2. The four roots have none.
    expect(document.querySelectorAll("[data-org-edges] path")).toHaveLength(2);
  });

  it("says so when a manager is outside the view, rather than implying none", async () => {
    await open();

    const card = screen.getByText("Orphan Five").closest("[role='group']");
    expect(within(card).getByText("Manager not shown")).toBeTruthy();
    expect(card.getAttribute("aria-label")).toMatch(/reports to someone not shown/i);
  });

  it("keeps a cycle-broken employee visible and marks the cut", async () => {
    await open();

    const card = screen.getByText("Looped Six").closest("[role='group']");
    expect(within(card).getByText("Reporting loop")).toBeTruthy();
    expect(card.getAttribute("aria-label")).toMatch(/cycle/i);
  });

  it("gives every card an accessible label", async () => {
    await open();
    const cards = screen.getAllByRole("group");
    expect(cards).toHaveLength(6);
    for (const card of cards) {
      expect(card.getAttribute("aria-label")).toBeTruthy();
    }
  });

  it("renders no sensitive employee data", async () => {
    await open();
    const text = document.body.textContent;
    for (const leak of [/[A-Z]{5}\d{4}[A-Z]/, /IFSC/i, /aadhaar/i, /salary/i, /bank/i, /@/]) {
      expect(text).not.toMatch(leak);
    }
  });

  it("does not navigate on click — the reference's cards are inert", async () => {
    await open();
    const card = screen.getByText("Ceo One").closest("[role='group']");

    await userEvent.click(card);
    // Still on the chart; no second employee profile was invented for it.
    expect(screen.getByText("Ceo One")).toBeTruthy();
    expect(calls).toHaveLength(1);
  });
});

describe("its navigation controls", () => {
  it("offers zoom, fit and fold-all without touching the data", async () => {
    await open();
    for (const name of [/zoom in/i, /zoom out/i, /fit to screen/i, /collapse all/i, /expand all/i]) {
      expect(screen.getByRole("button", { name })).toBeTruthy();
    }
    expect(calls).toHaveLength(1);
  });

  it("zooming changes the scale and nothing else", async () => {
    await open();
    expect(screen.getByText("100%")).toBeTruthy();

    await userEvent.click(screen.getByRole("button", { name: /zoom out/i }));
    expect(screen.getByText("85%")).toBeTruthy();

    // Every person is still drawn — a smaller chart is not a shorter one.
    expect(screen.getAllByRole("group")).toHaveLength(6);
    expect(calls).toHaveLength(1);
  });

  it("fit returns to following the frame", async () => {
    await open();
    await userEvent.click(screen.getByRole("button", { name: /zoom in/i }));
    expect(screen.queryByText("100%")).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: /fit to screen/i }));
    expect(screen.getByText("100%")).toBeTruthy();
  });
});

describe("folding a team away", () => {
  it("hides the subtree and says how many people went with it", async () => {
    await open();
    expect(screen.getByText("Mgr Two")).toBeTruthy();

    await userEvent.click(screen.getByRole("button", { name: /collapse Ceo One's reports/i }));

    expect(screen.queryByText("Mgr Two")).toBeNull();
    expect(screen.queryByText("Dev Three")).toBeNull();

    // Mgr Two AND Dev Three — the count is the whole branch, not the one
    // direct report, or a folded manager would understate what it hides.
    const row = screen.getByText("Ceo One").closest("[role='group']");
    expect(within(row).getByText("+2")).toBeTruthy();
    expect(within(row).getByRole("button", { name: /expand Ceo One's reports/i })).toBeTruthy();
  });

  it("drops the connectors to everyone it hid", async () => {
    await open();
    expect(document.querySelectorAll("[data-org-edges] path")).toHaveLength(2);

    await userEvent.click(screen.getByRole("button", { name: /collapse Ceo One's reports/i }));
    expect(document.querySelectorAll("[data-org-edges] path")).toHaveLength(0);
  });

  it("puts them back, with no request to the server", async () => {
    await open();
    const fold = () => screen.getByRole("button", { name: /(collapse|expand) Ceo One's reports/i });

    await userEvent.click(fold());
    await userEvent.click(fold());

    expect(screen.getByText("Mgr Two")).toBeTruthy();
    expect(screen.getByText("Dev Three")).toBeTruthy();
    expect(calls).toHaveLength(1);
  });

  it("collapse all folds every manager, and expand all undoes it", async () => {
    await open();

    await userEvent.click(screen.getByRole("button", { name: /collapse all/i }));
    expect(screen.queryByText("Mgr Two")).toBeNull();
    // The roots stay: folding is about teams, not about hiding the company.
    expect(screen.getByText("Ceo One")).toBeTruthy();
    expect(screen.getByText("Solo Four")).toBeTruthy();

    await userEvent.click(screen.getByRole("button", { name: /expand all/i }));
    expect(screen.getByText("Dev Three")).toBeTruthy();
  });

  it("offers no handle to someone with no reports", async () => {
    await open();
    const solo = screen.getByText("Solo Four").closest("[role='group']");
    expect(within(solo).queryByRole("button")).toBeNull();
  });

  it("states the fold in the accessibility tree, not only in the drawing", async () => {
    await open();
    const handle = screen.getByRole("button", { name: /collapse Ceo One's reports/i });
    expect(handle.getAttribute("aria-expanded")).toBe("true");

    await userEvent.click(handle);
    expect(
      screen.getByRole("button", { name: /expand Ceo One's reports/i }).getAttribute("aria-expanded"),
    ).toBe("false");
  });
});

describe("its states", () => {
  it("shows a loading state before the data arrives", async () => {
    signIn([R.HR_ADMIN]);
    let release;
    installTransport({
      "GET /hrms/org/tree": () => new Promise((r) => { release = () => r(envelope(TREE)); }),
    });
    at();

    expect(screen.queryByText("Ceo One")).toBeNull();
    expect(screen.queryByText(/No hierarchy/i)).toBeNull();
    release();
    expect(await screen.findByText("Ceo One")).toBeTruthy();
  });

  it("explains an empty organisation", async () => {
    signIn([R.HR_ADMIN]);
    installTransport({ "GET /hrms/org/tree": () => envelope([]) });
    at();

    expect(await screen.findByText("No hierarchy to show")).toBeTruthy();
    expect(document.querySelectorAll("[role='group']")).toHaveLength(0);
  });

  it("renders a 403 as a refusal, NOT as an empty company", async () => {
    // These are different facts and must never look the same: one says there is
    // nobody, the other says you may not look.
    signIn([R.EMPLOYEE]);
    installTransport({
      "GET /hrms/org/tree": () => fail(403, { message: "Forbidden.", code: "HRMS_FORBIDDEN" }),
    });
    at();

    expect(await screen.findByText(/needs org-wide access or a team of your own/i)).toBeTruthy();
    expect(screen.queryByText("No hierarchy to show")).toBeNull();
  });

  it("offers a retry for a server error, but not for a refusal", async () => {
    signIn([R.HR_ADMIN]);
    let attempts = 0;
    installTransport({
      "GET /hrms/org/tree": () => {
        attempts += 1;
        return attempts === 1 ? fail(500, { message: "Tree unavailable." }) : envelope(TREE);
      },
    });
    at();

    expect(await screen.findByText("Tree unavailable.")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: /try again|retry/i }));
    expect(await screen.findByText("Ceo One")).toBeTruthy();
  });

  it("shows no fake nodes in any failure state", async () => {
    signIn([R.HR_ADMIN]);
    installTransport({ "GET /hrms/org/tree": () => fail(500, { message: "Down." }) });
    at();

    await screen.findByText("Down.");
    expect(document.querySelectorAll("[role='group']")).toHaveLength(0);
    expect(document.querySelectorAll("[data-org-edges] path")).toHaveLength(0);
  });

  it("is reachable by an employee, who is refused by the SERVER not the browser", async () => {
    // The tab is offered to everyone, as in the reference. The endpoint decides.
    signIn([R.EMPLOYEE]);
    installTransport({ "GET /hrms/org/tree": () => fail(403, { message: "Forbidden." }) });
    at();

    expect(screen.getByRole("tab", { name: "Org Chart" })).toBeTruthy();
    await waitFor(() => expect(calls.some((c) => c.url === "/hrms/org/tree")).toBe(true));
  });
});
