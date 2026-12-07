import { useState } from 'react';
import {
  X,
  Clock,
  User,
  Folder,
  Flag,
  Calendar,
  CheckCircle2,
  ShieldCheck,
  MessageSquare,
  Plus,
  Loader2,
  FileText,
  PhoneCall,
  ExternalLink,
  Trash2,
} from 'lucide-react';
import {
  ReviseDateModal,
  TaskReminderModal,
  FollowUpModal,
  VerificationSubmitModal,
} from './DelegationModals';
import toast from 'react-hot-toast';
import delegationService from '../../services/delegation';
import { usePermissions } from '../../hooks/usePermissions';
import { isO2dMirror } from './TaskListView';
import { isTaskOverdue, isWebUrl, relationTo } from './taskOverdue';
import { BuddyAssignmentPanel } from '../../components/workqueue/BuddyAssignmentPanel';

function getInitials(first = '', last = '') {
  const f = first ? first.charAt(0) : '';
  const l = last ? last.charAt(0) : '';
  return (f + l).toUpperCase() || 'U';
}

const LIFECYCLE_STEPS = [
  { id: 'Pending', label: 'Pending' },
  { id: 'In Progress', label: 'In Progress' },
  { id: 'Awaiting Verification', label: 'Verification' },
  { id: 'Completed', label: 'Completed' },
];

export function TaskDetailsDrawer({
  isOpen,
  onClose,
  task,
  onUpdateStatus,
  onVerifyAndComplete,
  onAddSubtask,
  onToggleSubtask,
  onAddRemark,
  onReviseDueDate,
  onAddReminder,
  onAddFollowUp,
  onDeleteTask,
  onOverrideAssignee,
}) {
  /**
   * WHAT THIS DRAWER OFFERS, DECIDED ONCE.
   *
   * This component is the task detail view for FOUR screens - Delegation, All
   * Tasks, Loop Tasks and My Work - so gating it here is what stops the same
   * Delete button being permitted on one screen and not another. None of the
   * four checked anything before: every control below rendered for anybody who
   * could open a task.
   *
   * Three cells, because three different grants are involved:
   *
   *   edit      the ordinary content of a task - subtasks, remarks, the due
   *             date, reminders, follow-ups, and nudging the status along.
   *   complete  Verify & Complete. Closing somebody else's task out is the
   *             approval end of this module, not editing.
   *   delete    moving a task to the Trash Bin.
   *
   * The server enforces all three on every route these call. This decides what
   * is on screen.
   */
  const { can, user } = usePermissions();
  const canEdit = can('work_queue', 'tasks', 'edit');
  const canVerify = can('work_queue', 'completion', 'edit');
  const canDelete = can('work_queue', 'tasks', 'delete');
  // Choosing who does the work is the assignment cell; the server also checks
  // that the caller owns the task.
  const canAssign = can('work_queue', 'assignment', 'edit');

  const [remarkText, setRemarkText] = useState('');
  const [newSubtaskTitle, setNewSubtaskTitle] = useState('');
  const [submittingRemark, setSubmittingRemark] = useState(false);
  const [addingSubtask, setAddingSubtask] = useState(false);

  // Modal open states
  const [isReviseDateOpen, setIsReviseDateOpen] = useState(false);
  const [isReminderOpen, setIsReminderOpen] = useState(false);
  const [isFollowUpOpen, setIsFollowUpOpen] = useState(false);
  const [isVerifyOpen, setIsVerifyOpen] = useState(false);
  const [showDeleteModal, setShowDeleteModal] = useState(false);

  /*
   * A task mirrored from an O2D stage is a VIEW of work that lives in the
   * order. Deleting it here would leave the real stage untouched — still open,
   * still assigned, still counting against its SLA — with nobody looking at it,
   * which is why the server refuses. Offering the button anyway would make
   * "Delete" a thing that only ever produces an error toast.
   */
  const mirrored = isO2dMirror(task);
  const [isDeleting, setIsDeleting] = useState(false);

  if (!isOpen || !task) return null;

  const currentStepIndex = LIFECYCLE_STEPS.findIndex((s) => s.id === task.status);
  const isOverdue = isTaskOverdue(task);

  /*
   * The cells say what KIND of thing this viewer may do; the task says whether
   * they may do it HERE — the same rule the server applies. The doer moves the
   * work and submits it; the assigner (or a manager) verifies it and moves its
   * deadline. Nobody verifies their own work unless they also set it.
   */
  const rel = relationTo(task, user);
  const mayVerify = canVerify && rel.owner && !(rel.isDoer && !rel.assigner && task.verificationRequired);
  const mayReviseDate = rel.owner && !mirrored && task.status !== 'Completed';
  const doerSubmits = !rel.owner && task.verificationRequired;
  const quickStatuses = !rel.owner && task.status === 'Completed'
    ? []
    : ['In Progress', doerSubmits ? 'Awaiting Verification' : 'Completed'];
  const quickLabel = (st) => (st === 'Awaiting Verification' ? 'Submit for verification' : st);

  // Subtask progress
  const totalSubtasks = task.subtasks?.length || 0;
  const completedSubtasks = task.subtasks?.filter((s) => s.completed).length || 0;
  const progressPercent = totalSubtasks > 0 ? Math.round((completedSubtasks / totalSubtasks) * 100) : 0;

  const handlePostRemark = async (e) => {
    e.preventDefault();
    if (!remarkText.trim()) return;
    setSubmittingRemark(true);
    try {
      await onAddRemark(task._id, { text: remarkText.trim() });
      setRemarkText('');
    } catch (err) {
      toast.error('Failed to post remark');
    } finally {
      setSubmittingRemark(false);
    }
  };

  const handleAddSubtask = async (e) => {
    e.preventDefault();
    if (!newSubtaskTitle.trim()) return;
    setAddingSubtask(true);
    try {
      await onAddSubtask(task._id, { title: newSubtaskTitle.trim() });
      setNewSubtaskTitle('');
    } catch (err) {
      toast.error('Failed to add subtask');
    } finally {
      setAddingSubtask(false);
    }
  };

  const handleDeleteConfirm = async () => {
    setIsDeleting(true);
    try {
      if (onDeleteTask) {
        await onDeleteTask(task._id);
      } else {
        await delegationService.deleteDelegation(task._id);
        toast.success('Task moved to Trash Bin');
      }
      setShowDeleteModal(false);
      onClose?.();
    } catch (err) {
      console.error('Failed to delete task', err);
      toast.error(err?.response?.data?.message || 'Failed to delete task');
    } finally {
      setIsDeleting(false);
    }
  };

  return (
    <>
      <div className="fixed inset-0 z-50 flex justify-end bg-slate-900/40 backdrop-blur-sm animate-in fade-in duration-200">
        <div className="w-full max-w-2xl bg-white h-full shadow-enterprise-lg border-l border-slate-200 flex flex-col animate-in slide-in-from-right duration-300">
          {/* Header */}
          <div className="px-6 py-4 border-b border-slate-100 bg-slate-50/50 flex items-center justify-between">
            <div className="flex items-center gap-3">
              <span className="px-2.5 py-1 rounded-md text-xs font-bold uppercase bg-primary-50 text-primary-700 border border-primary-200">
                {task.category || 'Operations'}
              </span>
              <span className="text-xs font-bold text-slate-400">
                Created: {new Date(task.createdAt || Date.now()).toLocaleDateString('en-GB')}
              </span>
            </div>

            <div className="flex items-center gap-1.5">
              {!mirrored && canDelete && (
                <button
                  type="button"
                  onClick={() => setShowDeleteModal(true)}
                  className="p-1.5 rounded-lg text-slate-400 hover:text-error-600 hover:bg-error-50 transition-colors cursor-pointer"
                  title="Delete Task"
                  aria-label="Delete Task"
                >
                  <Trash2 className="w-5 h-5" />
                </button>
              )}
              <button
                type="button"
                onClick={onClose}
                className="p-1 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 transition-colors cursor-pointer"
                title="Close"
                aria-label="Close"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
          </div>

          {/* Drawer Body */}
          <div className="flex-1 overflow-y-auto p-6 space-y-6 custom-scrollbar">
            {/* Title & Priority */}
            <div>
              <div className="flex items-start justify-between gap-4 mb-2">
                <h2 className="text-base font-semibold text-slate-900 leading-tight">
                  {task.taskTitle}
                </h2>
                <span className="px-2.5 py-1 text-xs font-bold rounded-lg border uppercase shrink-0 bg-primary-50 text-primary-700 border-primary-200">
                  {task.priority || 'Medium'}
                </span>
              </div>

              {/* Assignee & Assigner Row */}
              <div className="flex flex-wrap items-center gap-4 text-xs text-slate-600 font-semibold pt-1">
                <div className="flex items-center gap-2">
                  <div className="w-7 h-7 rounded-full bg-primary-50 text-primary-700 font-bold text-[10px] flex items-center justify-center border border-primary-400">
                    {getInitials(task.doerFirstName, task.doerLastName)}
                  </div>
                  <span>
                    Doer: <strong>{task.doerFirstName} {task.doerLastName}</strong>
                  </span>
                </div>
                <span>•</span>
                <div>
                  Delegated by: <strong>{task.assignerName || 'You'}</strong>
                </div>
              </div>
            </div>

            <BuddyAssignmentPanel
              task={task}
              doerId={task.doerId}
              doerName={`${task.doerFirstName || ''} ${task.doerLastName || ''}`.trim()}
              onOverride={onOverrideAssignee && canAssign ? (payload) => onOverrideAssignee(task._id, payload) : undefined}
              loadUsers={delegationService.getUsers}
            />

            {/* Lifecycle Progress Stepper */}
            <div className="p-4 rounded-xl bg-slate-50 border border-slate-200/80 space-y-3">
              <div className="flex items-center justify-between text-xs font-semibold text-slate-700">
                <span>Task Lifecycle</span>
                <span className="text-primary-700">{task.status}</span>
              </div>

              <div className="grid grid-cols-4 gap-2">
                {LIFECYCLE_STEPS.map((step, idx) => {
                  const isDone = currentStepIndex >= idx;
                  const isCurrent = currentStepIndex === idx;

                  return (
                    <div key={step.id} className="flex flex-col items-center gap-1.5 text-center">
                      <div
                        className={`w-8 h-8 rounded-full flex items-center justify-center font-bold text-xs transition-all ${
                          isDone
                            ? 'bg-primary-600 text-white shadow-enterprise'
                            : 'bg-slate-200 text-slate-500'
                        } ${isCurrent ? 'ring-4 ring-primary-500/20' : ''}`}
                      >
                        {isDone ? <CheckCircle2 className="w-4 h-4" /> : idx + 1}
                      </div>
                      <span
                        className={`text-[10px] font-bold uppercase tracking-wider ${
                          isCurrent ? 'text-primary-700 font-bold' : 'text-slate-500'
                        }`}
                      >
                        {step.label}
                      </span>
                    </div>
                  );
                })}
              </div>

              {/* Status Action Buttons for Delegator */}
              {/*
                A viewer sees the lifecycle track above and no way to move it.
                The whole row goes rather than rendering an empty bordered strip
                where the buttons used to be.
              */}
              {(canVerify || canEdit) && (
              <div className="pt-3 border-t border-slate-200 flex flex-wrap items-center justify-between gap-2">
                {task.status === 'Awaiting Verification' ? (
                  mayVerify ? (
                  <button
                    type="button"
                    onClick={() => setIsVerifyOpen(true)}
                    className="inline-flex items-center justify-center font-medium rounded-lg transition-all active:scale-[0.98] disabled:opacity-50 disabled:pointer-events-none bg-primary-600 hover:bg-primary-700 text-white shadow-enterprise px-4 py-2 text-sm gap-2 w-full"
                  >
                    <ShieldCheck className="w-4 h-4" />
                    <span>Review & Verify Completion</span>
                  </button>
                  ) : (
                    <p className="text-xs font-medium text-slate-500">
                      Waiting on the assigner to verify this task.
                    </p>
                  )
                ) : canEdit && quickStatuses.length > 0 ? (
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-bold text-slate-500">Quick status:</span>
                    {quickStatuses.map((st) => (
                      <button
                        key={st}
                        type="button"
                        onClick={() => onUpdateStatus(task._id, { status: st })}
                        disabled={task.status === st}
                        className={`px-3 py-1 rounded-lg text-xs font-bold border transition-all ${
                          task.status === st
                            ? 'bg-slate-800 text-white border-slate-800'
                            : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-100'
                        }`}
                      >
                        {quickLabel(st)}
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>
              )}
            </div>

            {/* Quick Action Pills: Revise Date, Reminder, Follow Up */}
            {canEdit && (
            <div className="grid grid-cols-3 gap-2">
              {mayReviseDate && (
              <button
                type="button"
                onClick={() => setIsReviseDateOpen(true)}
                className="p-3 bg-white hover:bg-slate-50 border border-slate-200 rounded-lg text-left flex flex-col gap-1 transition-all"
              >
                <div className="flex items-center gap-1.5 text-xs font-bold text-slate-700">
                  <Calendar className="w-3.5 h-3.5 text-primary-700" />
                  <span>Revise Due Date</span>
                </div>
                <span className="text-[11px] font-medium text-slate-400">
                  {task.dueDate
                    ? new Date(task.dueDate).toLocaleDateString('en-GB')
                    : 'Not set'}
                </span>
              </button>
              )}

              <button
                type="button"
                onClick={() => setIsReminderOpen(true)}
                className="p-3 bg-white hover:bg-slate-50 border border-slate-200 rounded-lg text-left flex flex-col gap-1 transition-all"
              >
                <div className="flex items-center gap-1.5 text-xs font-bold text-slate-700">
                  <Clock className="w-3.5 h-3.5 text-warning-500" />
                  <span>Set Reminder</span>
                </div>
                <span className="text-[11px] font-medium text-slate-400">
                  {task.reminders?.length || 0} active
                </span>
              </button>

              <button
                type="button"
                onClick={() => setIsFollowUpOpen(true)}
                className="p-3 bg-white hover:bg-slate-50 border border-slate-200 rounded-lg text-left flex flex-col gap-1 transition-all"
              >
                <div className="flex items-center gap-1.5 text-xs font-bold text-slate-700">
                  <PhoneCall className="w-3.5 h-3.5 text-success-600" />
                  <span>Log Follow-Up</span>
                </div>
                <span className="text-[11px] font-medium text-slate-400">
                  {task.followUps?.length || 0} logged
                </span>
              </button>
            </div>
            )}

            {/* Description */}
            {task.description && (
              <div>
                <h4 className="text-xs font-bold uppercase text-slate-500 tracking-wider mb-2">
                  Task Instructions & Details
                </h4>
                {/* Plain text, never HTML: a stored description used to run as markup
                    in whoever opened the task. */}
                <p className="p-4 rounded-lg bg-slate-50/60 border border-slate-200 text-xs font-medium text-slate-700 leading-relaxed whitespace-pre-line">
                  {task.description}
                </p>
              </div>
            )}

            {/* Evidence & Proof Section */}
            {task.evidenceRequired && (
              <div className="p-4 rounded-lg border border-primary-200 bg-primary-50/40 space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-bold text-primary-900 flex items-center gap-1.5">
                    <FileText className="w-4 h-4 text-primary-600" />
                    Required Evidence Proof
                  </span>
                  <span className="text-[11px] font-bold uppercase text-primary-700">
                    {task.evidenceUrl ? 'Uploaded' : 'Pending Upload'}
                  </span>
                </div>
                {task.evidenceUrl ? (
                  <div className="pt-2 border-t border-primary-200/60 text-xs">
                    {isWebUrl(task.evidenceUrl) ? (
                      <a
                        href={task.evidenceUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="text-primary-600 font-bold hover:underline flex items-center gap-1"
                      >
                        <span>{task.evidenceUrl}</span>
                        <ExternalLink className="w-3 h-3" />
                      </a>
                    ) : (
                      <span className="text-slate-700 font-bold break-all">{task.evidenceUrl}</span>
                    )}
                    {task.evidenceNotes && (
                      <p className="text-slate-600 mt-1 italic">"{task.evidenceNotes}"</p>
                    )}
                  </div>
                ) : (
                  <p className="text-xs text-primary-800/80">
                    The assignee must attach proof before submitting for verification.
                  </p>
                )}
              </div>
            )}

            {/* Subtasks / Checklist */}
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <h4 className="text-xs font-bold uppercase text-slate-500 tracking-wider">
                    Subtasks Checklist
                  </h4>
                  <span className="text-xs font-bold text-slate-400">
                    ({completedSubtasks}/{totalSubtasks})
                  </span>
                </div>
                <span className="text-xs font-bold text-primary-700">{progressPercent}%</span>
              </div>

              {/* Progress bar */}
              <div className="w-full h-2 bg-slate-100 rounded-full overflow-hidden border border-slate-200/60">
                <div
                  className="h-full bg-primary-600 transition-all duration-300"
                  style={{ width: `${progressPercent}%` }}
                />
              </div>

              {/* Subtask list */}
              <div className="space-y-1.5">
                {task.subtasks?.map((st) => (
                  <label
                    key={st._id}
                    className="flex items-center gap-3 p-2.5 rounded-lg hover:bg-slate-50 border border-transparent hover:border-slate-200 cursor-pointer transition-colors"
                  >
                    {/*
                      Disabled rather than hidden: the tick is DATA - whether
                      this step is done - so a viewer still needs to read it.
                    */}
                    <input
                      type="checkbox"
                      checked={st.completed}
                      onChange={() => onToggleSubtask(task._id, st._id, !st.completed)}
                      disabled={!canEdit}
                      className="w-4 h-4 rounded border-slate-300 accent-primary-600 cursor-pointer disabled:cursor-default"
                    />
                    <span
                      className={`text-xs font-medium ${
                        st.completed ? 'line-through text-slate-400' : 'text-slate-700'
                      }`}
                    >
                      {st.title}
                    </span>
                  </label>
                ))}
              </div>

              {/* Add Subtask Input */}
              {canEdit && (
              <form onSubmit={handleAddSubtask} className="flex items-center gap-2 pt-1">
                <input
                  type="text"
                  value={newSubtaskTitle}
                  onChange={(e) => setNewSubtaskTitle(e.target.value)}
                  placeholder="Add a new checklist step..."
                  className="flex-1 px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg shadow-sm outline-none transition-all placeholder-slate-400 text-slate-900 focus:border-primary-500 focus:ring-1 focus:ring-primary-500"
                />
                <button
                  type="submit"
                  disabled={addingSubtask || !newSubtaskTitle.trim()}
                  className="h-9 px-3.5 bg-slate-800 hover:bg-slate-900 text-white rounded-lg text-xs font-bold flex items-center gap-1 disabled:opacity-50"
                >
                  {addingSubtask ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Plus className="w-3.5 h-3.5" />}
                  <span>Add</span>
                </button>
              </form>
              )}
            </div>

            {/* Date Revision History */}
            {task.dateRevisions?.length > 0 && (
              <div className="space-y-2">
                <h4 className="text-xs font-bold uppercase text-slate-500 tracking-wider">
                  Date Revision History
                </h4>
                <div className="space-y-2">
                  {task.dateRevisions.map((rev) => (
                    <div
                      key={rev._id}
                      className="p-3 rounded-lg bg-slate-50 border border-slate-200 text-xs"
                    >
                      <div className="flex items-center justify-between font-bold text-slate-700">
                        <span>New date: {new Date(rev.newDate).toLocaleDateString('en-GB')}</span>
                        <span className="text-[10px] text-slate-400">
                          {new Date(rev.createdAt).toLocaleDateString('en-GB')}
                        </span>
                      </div>
                      <p className="text-slate-600 mt-1 italic">Reason: "{rev.reason}"</p>
                      <div className="text-[10px] text-slate-400 mt-0.5">By {rev.revisedByName}</div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Remarks & Activity Feed */}
            <div className="space-y-3 pt-2">
              <div className="flex items-center gap-2">
                <MessageSquare className="w-4 h-4 text-primary-700" />
                <h4 className="text-xs font-bold uppercase text-slate-500 tracking-wider">
                  Activity & Remarks ({task.remarks?.length || 0})
                </h4>
              </div>

              {/* Feed */}
              <div className="space-y-2.5 max-h-60 overflow-y-auto custom-scrollbar">
                {task.remarks?.length === 0 ? (
                  <p className="text-xs text-slate-400 italic py-2">No remarks yet.</p>
                ) : (
                  task.remarks?.map((rem) => (
                    <div
                      key={rem._id}
                      className="p-3 rounded-lg bg-slate-50/80 border border-slate-200 text-xs space-y-1"
                    >
                      <div className="flex items-center justify-between">
                        <span className="font-bold text-slate-900">{rem.byName || 'Team Member'}</span>
                        <span className="text-[10px] text-slate-400">
                          {new Date(rem.createdAt).toLocaleDateString('en-GB', {
                            day: 'numeric',
                            month: 'short',
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                        </span>
                      </div>
                      <p className="text-slate-600 font-medium">{rem.text}</p>
                    </div>
                  ))
                )}
              </div>

              {/* Add Remark Box */}
              {/*
                The FEED above stays for everyone - a remark is part of the
                task's history and reading it is reading the task. Only posting
                one is an edit.
              */}
              {canEdit && (
              <form onSubmit={handlePostRemark} className="space-y-2 pt-2">
                <textarea
                  rows={2}
                  value={remarkText}
                  onChange={(e) => setRemarkText(e.target.value)}
                  placeholder="Post an update, comment, or note..."
                  className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg shadow-sm outline-none transition-all placeholder-slate-400 text-slate-900 focus:border-primary-500 focus:ring-1 focus:ring-primary-500 resize-none"
                />
                <div className="flex justify-end">
                  <button
                    type="submit"
                    disabled={submittingRemark || !remarkText.trim()}
                    className="inline-flex items-center justify-center font-medium rounded-lg transition-all active:scale-[0.98] disabled:opacity-50 disabled:pointer-events-none bg-primary-600 hover:bg-primary-700 text-white shadow-enterprise px-4 py-2 text-sm gap-2"
                  >
                    {submittingRemark && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                    <span>Post Remark</span>
                  </button>
                </div>
              </form>
              )}
            </div>

            {/* Where a mirrored task actually lives */}
            {mirrored && (
              <div className="pt-4 border-t border-slate-200">
                <div className="p-3.5 rounded-lg bg-primary-50/60 border border-primary-100/70">
                  <h5 className="text-xs font-bold text-primary-700">
                    Linked to O2D · {task.sourcePoNumber}
                  </h5>
                  <p className="text-[11px] text-primary-700/80 mt-0.5">
                    This is stage {task.sourceStageNumber} of order {task.sourcePoNumber}, kept in
                    step with Order Tracker in both directions. Completing it here completes the
                    stage. Its title, deadline and deletion belong to the order.
                  </p>
                </div>
              </div>
            )}

            {/* Danger Zone / Delete Task */}
            {!mirrored && canDelete && (
              <div className="pt-4 border-t border-slate-200">
                <div className="p-3.5 rounded-lg bg-error-50/60 border border-error-100/70 flex items-center justify-between gap-4">
                  <div>
                    <h5 className="text-xs font-bold text-error-600">Delete Task</h5>
                    <p className="text-[11px] text-error-600/80 mt-0.5">
                      Move this task to the Trash Bin. You can restore it anytime later.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowDeleteModal(true)}
                    className="inline-flex items-center justify-center font-medium rounded-lg transition-all active:scale-[0.98] disabled:opacity-50 disabled:pointer-events-none bg-transparent border border-slate-300 hover:bg-slate-50 text-slate-700 px-3 py-1.5 text-xs gap-1.5 text-error-600 hover:text-error-600 shrink-0 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Delete Task</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Sub-modals */}
      <ReviseDateModal
        isOpen={isReviseDateOpen}
        onClose={() => setIsReviseDateOpen(false)}
        task={task}
        onRevise={onReviseDueDate}
      />

      <TaskReminderModal
        isOpen={isReminderOpen}
        onClose={() => setIsReminderOpen(false)}
        task={task}
        onAddReminder={onAddReminder}
      />

      <FollowUpModal
        isOpen={isFollowUpOpen}
        onClose={() => setIsFollowUpOpen(false)}
        task={task}
        onAddFollowUp={onAddFollowUp}
      />

      <VerificationSubmitModal
        isOpen={isVerifyOpen}
        onClose={() => setIsVerifyOpen(false)}
        task={task}
        onVerify={onVerifyAndComplete}
      />

      {/* Delete Confirmation Modal */}
      {showDeleteModal && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-slate-900/40 backdrop-blur-sm animate-in fade-in duration-200"
          onClick={() => !isDeleting && setShowDeleteModal(false)}
        >
          <div
            className="bg-white rounded-xl p-6 max-w-md w-full shadow-enterprise-lg border border-slate-100 space-y-4 animate-in zoom-in-95 duration-200"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Header */}
            <div className="flex items-start gap-3.5">
              <div className="w-10 h-10 rounded-lg bg-error-100 text-error-600 flex items-center justify-center shrink-0">
                <Trash2 className="w-5 h-5" />
              </div>
              <div className="flex-1 min-w-0">
                <h3 className="text-base font-bold text-slate-900 leading-snug">
                  Delete Task?
                </h3>
                <p className="text-xs text-slate-500 mt-1 leading-relaxed">
                  This task will be soft-deleted and moved to the Trash Bin. You can restore it anytime from the Trash view.
                </p>
              </div>
            </div>

            {/* Task Preview Card */}
            <div className="p-3 bg-slate-50 rounded-lg border border-slate-200/80 space-y-1">
              <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 block">
                Task to delete
              </span>
              <p className="text-xs font-bold text-slate-900 line-clamp-2">
                {task.taskTitle || 'Untitled Task'}
              </p>
              <div className="flex items-center gap-2 pt-1 text-[11px] text-slate-500">
                <span className="px-1.5 py-0.5 rounded bg-slate-200 text-slate-700 font-semibold text-[10px]">
                  {task.status}
                </span>
                {task.doerFirstName && (
                  <>
                    <span>•</span>
                    <span>Assignee: {task.doerFirstName} {task.doerLastName}</span>
                  </>
                )}
              </div>
            </div>

            {/* Actions */}
            <div className="flex items-center justify-end gap-2.5 pt-2 border-t border-slate-100">
              <button
                type="button"
                disabled={isDeleting}
                onClick={() => setShowDeleteModal(false)}
                className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold rounded-lg transition-colors cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isDeleting}
                onClick={handleDeleteConfirm}
                className="inline-flex items-center justify-center font-medium rounded-lg transition-all active:scale-[0.98] disabled:opacity-50 disabled:pointer-events-none bg-error-500 hover:bg-error-600 text-white shadow-enterprise px-4 py-2 text-sm gap-2 cursor-pointer"
              >
                {isDeleting ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Deleting...</span>
                  </>
                ) : (
                  <>
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Delete Task</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

export default TaskDetailsDrawer;
