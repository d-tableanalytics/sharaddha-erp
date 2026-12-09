import { Badge } from "../../../components/ui/Badge";
import { formatDay, formatDays } from "../../../services/hrms";

/**
 * Small pieces the leave tabs share.
 *
 * Kept local to the module rather than promoted: nothing outside Leave renders
 * a leave status or a leave range, and a shared component with one consumer is
 * a shared component nobody can change safely.
 */

const STATUS = {
  pending: { label: "Pending", variant: "warning" },
  approved: { label: "Approved", variant: "success" },
  rejected: { label: "Rejected", variant: "danger" },
  cancelled: { label: "Cancelled", variant: "neutral" },
};

/** Colour is never the only signal — the word is always there too. */
export function LeaveStatusBadge({ status }) {
  const meta = STATUS[status] ?? { label: status, variant: "neutral" };
  return <Badge variant={meta.variant}>{meta.label}</Badge>;
}

/** `5 Jan 2026` for one day, `5 – 9 Jan 2026` for a range. */
export function LeaveRange({ startDate, endDate }) {
  if (startDate === endDate) return <span>{formatDay(startDate)}</span>;
  return (
    <span>
      {formatDay(startDate)} <span className="text-slate-400">–</span> {formatDay(endDate)}
    </span>
  );
}

const UNIT_LABEL = {
  full_day: "Full day",
  half_day: "Half day",
  hour: "Hourly",
  mixed: "Mixed",
};

/** "2 days · Full day", or "0.25 days · Hourly 10:00–12:00". */
export function LeaveDuration({ request }) {
  const unit = UNIT_LABEL[request.durationUnit] ?? request.durationUnit;
  const window =
    request.durationUnit === "hour" && request.hourFrom
      ? ` ${request.hourFrom}–${request.hourTo}`
      : "";
  const half =
    request.durationUnit === "half_day" && request.halfDayPeriod
      ? ` (${request.halfDayPeriod === "first" ? "1st" : "2nd"} half)`
      : "";

  return (
    <span className="whitespace-nowrap">
      <span className="font-semibold text-slate-800">{formatDays(request.durationValue)}</span>
      <span className="text-slate-400"> · </span>
      <span className="text-slate-500">
        {unit}
        {half}
        {window}
      </span>
    </span>
  );
}

/** The leave type, in its own colour when one is configured. */
export function LeaveTypeChip({ code, name, color }) {
  return (
    <span
      className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-800"
      title={name ?? code}
    >
      <span
        aria-hidden="true"
        className="h-2.5 w-2.5 shrink-0 rounded-full border border-black/10"
        style={{ background: color ?? "#94a3b8" }}
      />
      {code ?? "—"}
    </span>
  );
}

/**
 * WHO ACTUALLY DECIDED — not who the request was routed to.
 *
 * `approverEmployeeId` on a step is the person the request was SENT to, and
 * for a long time it was the only name on record. An approver holding
 * `leave:approve:org` (HR Admin, Super Admin) may decide any request and
 * routinely does when a manager is away — and the decision was stamped onto
 * the manager's step, so every screen showed a manager's name against a
 * decision that manager never made. The server now records `decidedBy` on
 * the step itself; this renders it.
 *
 * When the decider is not the routed approver the server sets
 * `decidedByOverride`, and the routed name is shown too — otherwise the
 * requester sees HR's name and has no way to tell it was an override rather
 * than their manager having been HR all along.
 *
 * Renders nothing for a request with no decision yet, so it is safe to drop
 * into a column that also holds pending rows.
 */
export function LeaveDecidedBy({ request }) {
  const step = (request?.approvalChain ?? []).find((s) => s.decidedAt);
  const name = step?.decidedByName;
  if (!step || !name) return null;

  return (
    <span className="block truncate text-xs text-slate-500" title={name}>
      by {name}
      {step.decidedByOverride && step.approverName ? (
        <span className="text-slate-400"> (for {step.approverName})</span>
      ) : null}
    </span>
  );
}
