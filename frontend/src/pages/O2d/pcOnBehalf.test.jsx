import { describe, test, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";

import { StageTimeline } from "./o2dShared";
import { STAGE_STATUS } from "@shared/constants/o2d.js";

/**
 * The PC closes somebody else's stage from the Progress tab.
 *
 * ---------------------------------------------------------------------------
 * WHY THIS IS A UI TEST AND NOT A SECOND COPY OF THE BACKEND'S
 * ---------------------------------------------------------------------------
 *
 * `backend/tests/pc-fms-authority.test.js` already proves the hard half: a PC
 * may complete a stage named to an employee, the stage row never changes hands
 * (`assignedTo` stays the employee, `completedBy` becomes the PC), the audit
 * line says "on behalf of", and the mirrored Checklist task closes with the
 * doer still credited. None of that is re-asserted here.
 *
 * What was NOT pinned anywhere is the single line in `StageTimeline` that
 * decides whether the button is drawn at all:
 *
 *     const canAct = actionableStages.includes(stage.stageNumber) && isCurrent;
 *
 * Read it twice and the important thing is what it does NOT mention:
 * `stage.assignedTo`. That omission is the feature — the server having said
 * "you may work stage 3" is the whole answer, and the assignment line beside
 * the button is information, not a gate. The obvious "tidy-up" is to add
 * `&& !stage.assignedTo` or `&& stage.assignedTo === me`, which would silently
 * take the PC's on-behalf completion away while every backend test stayed
 * green. These tests exist to fail loudly if anybody does that.
 *
 * The three negatives below are the other half of the same line, and they are
 * what stops "the PC sees a button" from degenerating into "a button is always
 * drawn": a stage the viewer may not work, a stage that is not current, and a
 * stage already finished all keep the button off the screen. The last is the
 * duplicate-completion fence as the UI states it.
 *
 * `actionableStages` is passed, never derived: the drawer gets it from
 * `GET /o2d/tasks`, and for a PC that is every enabled stage (see
 * `visibilityFilter` in task.service.js). Recomputing the role→stage map here
 * would be the exact duplication OrderDrawer.jsx's header warns against.
 */

const SEND_SOR_PI = 3;

/** Stage 3, open, and named to a Sales employee — the screenshot's case. */
const assignedToSomebodyElse = (extra = {}) => ({
  stageNumber: SEND_SOR_PI,
  stageName: "Send SOR + PI to Customer",
  status: STAGE_STATUS.OVERDUE,
  ownerRole: "Billing",
  assignedTo: "u-sales-1",
  assignedToName: "Sales1",
  checklistOccurrenceId: "occ-1",
  ...extra,
});

const timeline = (stage, { actionableStages = [], onAct = vi.fn() } = {}) => {
  render(
    <StageTimeline
      stages={[stage]}
      currentStage={SEND_SOR_PI}
      actionableStages={actionableStages}
      onAct={onAct}
    />,
  );
  return screen.queryByRole("button", { name: /complete this stage/i });
};

describe("a stage assigned to somebody else", () => {
  test("still offers Complete to a viewer the server marked actionable", () => {
    // The PC's case: stage 3 is Billing's, worked by Sales1, and the PC is
    // named by no stage master at all — `actionable` reaches them because
    // `act_on_behalf_o2d` widens WHOSE stage, not what may be done to it.
    expect(timeline(assignedToSomebodyElse(), { actionableStages: [SEND_SOR_PI] })).toBeTruthy();
  });

  test("and the assignee is still named beside the button, not replaced by it", () => {
    // The audit trail's promise, as the screen states it: completing on behalf
    // of somebody does not quietly make the work yours. If this line ever
    // disappears, the PC loses the one on-screen cue telling them whose task
    // they are about to close.
    timeline(assignedToSomebodyElse(), { actionableStages: [SEND_SOR_PI] });
    expect(screen.getByText("Sales1")).toBeTruthy();
    expect(screen.getByText(/in their Checklist/i)).toBeTruthy();
  });

  test("clicking it hands the whole stage to the drawer's completion flow", () => {
    // Not a bespoke on-behalf endpoint: the same `onAct` the assignee's own
    // click uses, so the mandatory fields, document rules and SLA stamping are
    // one code path with one set of rules.
    const onAct = vi.fn();
    timeline(assignedToSomebodyElse(), { actionableStages: [SEND_SOR_PI], onAct }).click();
    expect(onAct).toHaveBeenCalledTimes(1);
    expect(onAct.mock.calls[0][0]).toMatchObject({ stageNumber: SEND_SOR_PI, assignedTo: "u-sales-1" });
  });
});

describe("and the button is still refused where it should be", () => {
  test("a viewer the server did not mark actionable gets none", () => {
    // Accounts opening the same order. The assignment line is unchanged — only
    // the button goes, because only the permission differs.
    expect(timeline(assignedToSomebodyElse(), { actionableStages: [5, 6] })).toBeNull();
    expect(screen.getByText("Sales1")).toBeTruthy();
  });

  test("a future stage cannot be pre-completed, even by a PC", () => {
    // `isCurrent` is a property of the row, not the viewer: out-of-order work
    // goes through the override path, which is audited separately.
    render(
      <StageTimeline
        stages={[assignedToSomebodyElse({ stageNumber: 7, status: STAGE_STATUS.LOCKED })]}
        currentStage={SEND_SOR_PI}
        actionableStages={[SEND_SOR_PI, 7]}
        onAct={vi.fn()}
      />,
    );
    expect(screen.queryByRole("button", { name: /complete this stage/i })).toBeNull();
  });

  test("an already-completed stage offers no second completion", () => {
    // The duplicate-completion fence as the screen shows it. The engine
    // refuses a re-close regardless; this keeps the UI from inviting one.
    expect(
      timeline(assignedToSomebodyElse({ status: STAGE_STATUS.DONE_ON_TIME }), {
        actionableStages: [SEND_SOR_PI],
      }),
    ).toBeNull();
  });
});
