import dotenv from 'dotenv';
import http from 'http';
import cron from 'node-cron';

import app from './app.js';
import { connectDatabase } from './config/database.js';
import { seedBrands, loadBrands } from './utils/brandRegistry.js';
import { describePortal } from './config/portal.js';
// Read at boot only to REPORT the setting; the mail path reads it per call.
import { mailEnabled as hrmsMailEnabled } from './modules/hrms/inbox/mail.service.js';
import { bootstrapHrms } from './modules/hrms/hrms.bootstrap.js';
import { runHrmsRetentionSweep } from './modules/hrms/retention/retention.sweep.js';
import { runAcademyReminderSweep } from './modules/hrms/academy/reminder.service.js';
import { seedO2dStages } from './config/seedO2dStages.js';
import { runEscalationSweep, sendDailySummary } from './modules/o2d/escalation.service.js';
import { retryFailedInvoices } from './modules/o2d/invoicing.service.js';
import { runScheduledBuddySweep } from './modules/workqueue/buddy.service.js';
import { startRoleSync } from './utils/roleResolver.js';
import {
  retryFailedSyncs,
  reconcileEmployeeRecords,
} from './modules/hrms/employees/employeeSync.service.js';

dotenv.config();

const PORT = process.env.PORT || 5001;

const server = http.createServer(app);

/**
 * ───────────────────────────────────────────────────────────────────────────
 * WHAT THIS PROCESS DELIBERATELY DOES NOT DO
 * ───────────────────────────────────────────────────────────────────────────
 *
 * NO SEEDING. `seedDefaultRoles`, `seedInventoryDefaults` and `seedAlertRules`
 * stay in the Customer Portal and run there. They are idempotent, so running
 * them here would very probably be harmless — but "very probably harmless" is
 * not the standard for a process that shares a database with a live system.
 * One writer owns the seed, and it is the repository that has always owned it.
 * If the `roles` collection is ever genuinely empty, boot the Customer Portal.
 *
 * NO SOCKET.IO. The realtime channel carries inventory alerts, which are a
 * Customer Portal concern. HRMS's own notification centre (the inbox bell)
 * polls — see shared/constants/inbox.js — so nothing here needs a socket.
 *
 * NO RESERVATION / PO / IMPORT-SWEEP / REPORT JOBS. Those are the Customer
 * Portal's, and every one of them writes. Running a second copy against the
 * same database would settle the same purchase orders twice.
 */

// ───────────────────────────────────────────────────────────────────────────
// The one HRMS background job, and the reason it is OFF by default
// ───────────────────────────────────────────────────────────────────────────
//
// `runHrmsRetentionSweep` DELETES data — audit rows, attendance selfies,
// employee documents and inbox items past their configured window. It is
// currently scheduled by the Customer Portal's daily 00:00 cron, and both
// repositories point at the same database.
//
// Two processes running the same destructive sweep at the same minute is the
// exact failure §11 of the migration brief warns about. So the switch is
// explicit and defaults to OFF:
//
//   1. deploy this portal with HRMS_RETENTION_CRON=disabled (the default)
//   2. remove the runHrmsRetentionSweep call from the Customer Portal's cron
//   3. only then set HRMS_RETENTION_CRON=enabled here
//
// Ownership is then unambiguous and answerable from one environment variable
// per deployment, rather than from remembering which repo was edited when.
const RETENTION_CRON_ENABLED = process.env.HRMS_RETENTION_CRON === 'enabled';
const RETENTION_CRON_SCHEDULE = process.env.HRMS_RETENTION_CRON_SCHEDULE || '0 0 * * *';

// ───────────────────────────────────────────────────────────────────────────
// SI ACADEMY REMINDERS
// ───────────────────────────────────────────────────────────────────────────
//
// Raises the "due soon" and "overdue" training notifications. It SENDS things
// to people, so it follows the same rule the retention sweep does and defaults
// to OFF: every scheduled writer needs exactly one owner, and ownership should
// be answerable from one environment variable per deployment.
//
// Unlike retention there is no hand-over to coordinate — SI Academy exists only
// in this repository, so there is no second process that might already be
// running it. Set ACADEMY_REMINDER_CRON=enabled on exactly ONE instance; two
// instances would double every reminder, and a reminder cannot be un-sent.
//
// The sweep itself is idempotent by design — it notifies on a CHANGE of due
// state rather than on the state — so a misconfiguration costs duplicates
// within a single day rather than a daily repeat forever. That is defence in
// depth, not the reason the guard exists.
const ACADEMY_CRON_ENABLED = process.env.ACADEMY_REMINDER_CRON === 'enabled';
// 08:00, so a reminder lands before the working day rather than during it.
// The TIMEZONE is pinned for the same reason the O2D summary pins its own:
// node-cron reads an expression in SERVER LOCAL TIME, and a container
// defaulting to UTC would fire this at 13:30 IST.
const ACADEMY_CRON_SCHEDULE = process.env.ACADEMY_REMINDER_SCHEDULE || '0 8 * * *';
const ACADEMY_CRON_TIMEZONE = process.env.ACADEMY_REMINDER_TIMEZONE || 'Asia/Kolkata';

// ───────────────────────────────────────────────────────────────────────────
// O2D BACKGROUND WORK
// ───────────────────────────────────────────────────────────────────────────
//
// The escalation sweep SENDS THINGS to people. Both repositories point at the
// same database, so two processes running it would mean every reminder twice —
// and unlike the retention sweep, the damage is not recoverable by re-running
// something: a manager cannot be un-emailed.
//
// The notification layer's unique `dedupeKey` makes a double-send a no-op even
// if this is misconfigured, so the guard here is defence in depth rather than
// the only thing standing between a user and duplicate mail. It still defaults
// to OFF, for the same reason the retention cron does: ownership should be
// answerable from one environment variable per deployment.
//
// O2D lives ONLY in this repository, so unlike retention there is no
// coordination step — set O2D_CRON=enabled on exactly one Employee Portal
// instance.
const O2D_CRON_ENABLED = process.env.O2D_CRON === 'enabled';
// Every 5 minutes. Tighter than the shortest SLA (5 working minutes for stage
// 2) would be pointless — the sweep cannot warn about a deadline before it has
// been set — and looser would let an overdue stage sit unnoticed for longer
// than the stage was allowed to take.
const O2D_SWEEP_SCHEDULE = process.env.O2D_SWEEP_SCHEDULE || '*/5 * * * *';
// 09:00, so it lands before the working day rather than during it.
//
// The TIMEZONE is pinned below rather than left to the server's clock. node-cron
// interprets an expression in SERVER LOCAL TIME by default, so "09:00" means
// 09:00 in whatever zone the host happens to run in — and a container defaulting
// to UTC would fire this at 14:30 IST, in the middle of the afternoon. The whole
// business runs on IST; the schedule should say so rather than depend on
// deployment configuration nobody will check.
const O2D_SUMMARY_SCHEDULE = process.env.O2D_SUMMARY_SCHEDULE || '0 9 * * *';
const O2D_CRON_TIMEZONE = process.env.O2D_CRON_TIMEZONE || 'Asia/Kolkata';
/**
 * Hourly, not every five minutes.
 *
 * An invoice that failed because Zoho was unreachable will still be failing a
 * minute later, and each attempt is a write against a billing system. The sweep
 * is a safety net for a transient outage, not a tight retry loop — and
 * `maxAttempts` stops a permanently broken invoice from being retried forever.
 */
const O2D_INVOICE_RETRY_SCHEDULE = process.env.O2D_INVOICE_RETRY_SCHEDULE || '15 * * * *';

/**
 * Work Queue Buddy System rotation.
 *
 * ON unless `WORK_QUEUE_BUDDY_CRON=disabled` — unlike the sweeps above, because
 * a buddy task whose rotation never runs silently stays with an absent primary,
 * which is the one thing the feature exists to prevent. It only ever touches
 * tasks somebody set up with a buddy chain, and every write is a
 * compare-and-set, so running it often (or twice) changes nothing twice.
 *
 * Every 15 minutes: leave approved this morning, or an absence marked at
 * 10:00, reaches the backup within the quarter hour.
 */
const BUDDY_CRON_ENABLED = process.env.WORK_QUEUE_BUDDY_CRON !== 'disabled';
const BUDDY_CRON_SCHEDULE = process.env.WORK_QUEUE_BUDDY_SCHEDULE || '*/15 * * * *';

// ───────────────────────────────────────────────────────────────────────────
// EMPLOYEE PORTAL -> HRMS SYNC SWEEPS
// ───────────────────────────────────────────────────────────────────────────
//
// Defaults ON (`!== 'disabled'`), unlike the sweeps that send mail. The
// reasoning is at the call site; in short, these are idempotent writes behind a
// unique index, so a second process racing a first loses and does nothing,
// while the cost of leaving them off is employees silently missing from HRMS.
const EMPLOYEE_SYNC_CRON_ENABLED = process.env.HRMS_EMPLOYEE_SYNC_CRON !== 'disabled';
// Every five minutes. The backoff on a queued job is what spaces out the actual
// retries; this only decides how soon a job that has become due is noticed.
const EMPLOYEE_SYNC_RETRY_SCHEDULE = process.env.HRMS_EMPLOYEE_SYNC_RETRY_SCHEDULE || '*/5 * * * *';
// 02:30, out of the working day: the full sweep reads every account, and on a
// healthy system it finds nothing to do.
const EMPLOYEE_SYNC_RECONCILE_SCHEDULE = process.env.HRMS_EMPLOYEE_SYNC_RECONCILE_SCHEDULE || '30 2 * * *';
// Pinned for the same reason every other schedule here is: node-cron reads an
// expression in SERVER LOCAL TIME, and a container defaulting to UTC would run
// this at 08:00 IST, in the middle of the morning.
const EMPLOYEE_SYNC_TIMEZONE = process.env.HRMS_EMPLOYEE_SYNC_TIMEZONE || 'Asia/Kolkata';
// Long enough for the connection pool, the role cache and the brand cache to
// settle before a sweep starts reading every account.
const EMPLOYEE_SYNC_BOOT_DELAY_MS = Number(process.env.HRMS_EMPLOYEE_SYNC_BOOT_DELAY_MS) || 20_000;

const runBuddyRotation = () =>
  runScheduledBuddySweep()
    .then((r) => {
      // Logged only when something moved, like the O2D sweep.
      if (r.activated || r.restored || r.noAssignee || r.failed) {
        console.log(
          `[WorkQueue] Buddy rotation ${r.day}: ${r.activated} backup(s) activated, `
            + `${r.restored} returned to primary, ${r.noAssignee} with nobody available`
            + `${r.failed ? `, ${r.failed} failed` : ''}.`,
        );
      }
    })
    .catch((err) => console.error('[WorkQueue] Buddy rotation failed:', err.message));

const startServer = async () => {
  await connectDatabase();

  /*
   * The role cache. This server used to load roles only after its OWN role
   * saves, so after every restart built-in roles ran on compiled defaults
   * (revocations ignored) and custom roles resolved to nothing, and saves made
   * on the Customer Portal never arrived. Load now, then follow every change
   * to the shared `roles` collection within seconds (utils/roleResolver.js).
   */
  await startRoleSync();

  /*
   * The brand list (utils/brandRegistry.js, shared with the Customer Portal,
   * where brands are created). Loaded before the first request and re-read
   * every minute, so a brand created there appears on User Management here
   * without a restart, and an account saved here keeps its flag for it.
   */
  await seedBrands();
  setInterval(() => { loadBrands(); }, Number(process.env.BRAND_CACHE_REFRESH_MS) || 60_000).unref();

  // Register the HRMS retention handlers, reference providers and file access
  // rules. Explicit and central, so what is armed in a running system is
  // answerable by reading modules/hrms/hrms.bootstrap.js — and so importing an
  // HRMS service from a script does not arm a background behaviour as a side
  // effect.
  await bootstrapHrms();

  if (RETENTION_CRON_ENABLED) {
    cron.schedule(RETENTION_CRON_SCHEDULE, () => {
      console.log('[Cron] Running the HRMS retention sweep...');
      runHrmsRetentionSweep().catch((err) =>
        console.error('[Cron] HRMS retention sweep failed:', err.message),
      );
    });
    console.log(`[Cron] HRMS retention sweep scheduled: ${RETENTION_CRON_SCHEDULE}`);
  } else {
    console.log(
      '[Cron] HRMS retention sweep DISABLED (HRMS_RETENTION_CRON is not "enabled"). ' +
        'The Customer Portal is still running it. See the note in server.js.',
    );
  }

  if (ACADEMY_CRON_ENABLED) {
    cron.schedule(
      ACADEMY_CRON_SCHEDULE,
      () => {
        runAcademyReminderSweep()
          .then((r) => {
            // Logged only when it did something, for the same reason the O2D
            // sweep is: a daily line saying "0, 0" is how a log stops being read.
            if (r.dueSoon || r.overdue) {
              console.log(
                `[Academy] Reminders: ${r.dueSoon} due soon, ${r.overdue} overdue `
                  + `(of ${r.examined} live assignments).`,
              );
            }
            if (r.truncated) {
              console.warn(
                '[Academy] Reminder sweep hit its batch ceiling; some assignments were not '
                  + 'examined this run. They will be picked up tomorrow.',
              );
            }
          })
          .catch((err) => console.error('[Academy] Reminder sweep failed:', err.message));
      },
      { timezone: ACADEMY_CRON_TIMEZONE },
    );
    console.log(
      `[Cron] SI Academy reminders scheduled: ${ACADEMY_CRON_SCHEDULE} (${ACADEMY_CRON_TIMEZONE})`,
    );
  } else {
    console.log(
      '[Cron] SI Academy reminders DISABLED (ACADEMY_REMINDER_CRON is not "enabled"). '
        + 'Assignment and completion notifications still work; only the scheduled '
        + 'due-soon and overdue reminders are off.',
    );
  }

  /**
   * The twelve stages, if they are not there.
   *
   * Per-stage and idempotent: a stage already present is left ALONE, so a
   * restart cannot revert an SLA an administrator tuned. Safe to run on every
   * boot, and running it here means a fresh deployment works without somebody
   * remembering to run a script.
   */
  try {
    const seeded = await seedO2dStages();
    console.log(
      `[O2D] Stage master: ${seeded.inserted} inserted, ${seeded.kept} already present.`,
    );
  } catch (error) {
    // Not fatal. The engine refuses to create an order against an empty master
    // with a message that says so, which is a better failure than a server that
    // will not start.
    console.error('[O2D] Could not seed the stage master:', error.message);
  }

  if (O2D_CRON_ENABLED) {
    cron.schedule(O2D_SWEEP_SCHEDULE, () => {
      runEscalationSweep()
        .then((r) => {
          // Logged only when it did something. A line every five minutes saying
          // "0, 0, 0" is how a log stops being read.
          if (r.dueSoon || r.overdue || r.escalated) {
            console.log(
              `[O2D] Sweep: ${r.dueSoon} due-soon, ${r.overdue} overdue, ${r.escalated} escalated `
                + `(of ${r.scanned} open stages).`,
            );
          }
        })
        .catch((err) => console.error('[O2D] Escalation sweep failed:', err.message));
    });

    cron.schedule(
      O2D_SUMMARY_SCHEDULE,
      () => {
        sendDailySummary()
          .then((r) => console.log(`[O2D] Daily summary: ${r.sent ? 'sent' : r.reason}.`))
          .catch((err) => console.error('[O2D] Daily summary failed:', err.message));
      },
      { timezone: O2D_CRON_TIMEZONE },
    );

    cron.schedule(O2D_INVOICE_RETRY_SCHEDULE, () => {
      retryFailedInvoices()
        .then((r) => {
          // Silent when there was nothing to retry, for the same reason the
          // escalation sweep is.
          if (r.attempted) {
            console.log(
              `[O2D] Invoice retry: ${r.succeeded} succeeded, ${r.stillFailed} still failing `
                + `(of ${r.attempted} attempted).`,
            );
          }
        })
        .catch((err) => console.error('[O2D] Invoice retry failed:', err.message));
    });

    console.log(
      `[O2D] Escalation sweep scheduled: ${O2D_SWEEP_SCHEDULE}; `
        + `daily summary: ${O2D_SUMMARY_SCHEDULE} ${O2D_CRON_TIMEZONE}; `
        + `invoice retry: ${O2D_INVOICE_RETRY_SCHEDULE}.`,
    );
  } else {
    console.log('[O2D] Background sweeps DISABLED (O2D_CRON is not "enabled").');
  }

  /**
   * ─────────────────────────────────────────────────────────────────────────
   * EMPLOYEE PORTAL -> HRMS SYNCHRONISATION
   * ─────────────────────────────────────────────────────────────────────────
   *
   * Every portal write path already syncs INLINE - creating a user creates the
   * employee in the same request. These two sweeps are what make the guarantee
   * survive the cases an inline call cannot cover:
   *
   *   RETRY       a sync that failed because the database blinked. The row sits
   *               in `employeesyncjobs` with a backoff; this drains it.
   *   RECONCILE   accounts no inline call ever saw - everybody who existed
   *               before this feature, anyone a script or a migration created,
   *               and anyone whose queue row was lost. It is the backstop that
   *               turns "every path calls the sync" into "every account has a
   *               record", which is the claim that actually matters.
   *
   * ON by default, unlike the sweeps above it. Those SEND things to people, so
   * running them in two processes means two emails; these are idempotent writes
   * to one collection behind a unique index, so a second process racing a first
   * loses the race and does nothing. The failure mode of leaving them off -
   * employees quietly missing from the HRMS - is the exact thing this feature
   * exists to prevent, so the default is the safe direction.
   *
   * Set HRMS_EMPLOYEE_SYNC_CRON=disabled to turn them off.
   */
  if (EMPLOYEE_SYNC_CRON_ENABLED) {
    cron.schedule(EMPLOYEE_SYNC_RETRY_SCHEDULE, () => {
      retryFailedSyncs()
        .then((r) => {
          // Silent when the backlog was empty, which is almost every run. A
          // line every five minutes saying "0" is how a log stops being read.
          if (r.attempted) {
            console.log(
              `[hrms:sync] Retry: ${r.succeeded} synced, ${r.stillFailing} still failing, `
                + `${r.abandoned} abandoned (of ${r.attempted} queued).`,
            );
          }
        })
        .catch((err) => console.error('[hrms:sync] Retry sweep failed:', err.message));
    });

    cron.schedule(
      EMPLOYEE_SYNC_RECONCILE_SCHEDULE,
      () => {
        reconcileEmployeeRecords()
          .then((r) => {
            if (r.created || r.failed) {
              console.log(
                `[hrms:sync] Reconciliation: ${r.created} employee record(s) created, `
                  + `${r.failed} failed (of ${r.examined} accounts examined).`,
              );
            }
          })
          .catch((err) => console.error('[hrms:sync] Reconciliation failed:', err.message));
      },
      { timezone: EMPLOYEE_SYNC_TIMEZONE },
    );

    /**
     * And once at boot, after a short delay.
     *
     * A deploy is exactly when the backlog is most likely to be non-empty -
     * requests cut off mid-sync - and the first run of this feature has every
     * pre-existing staff account to create. Waiting for the small hours would
     * mean the first day after the deploy is the one day the directory is
     * wrong.
     *
     * Delayed so it does not compete with the rest of boot, and `unref`ed so it
     * can never hold the process open.
     */
    setTimeout(() => {
      reconcileEmployeeRecords()
        .then((r) => {
          if (r.created || r.failed) {
            console.log(
              `[hrms:sync] Boot reconciliation: ${r.created} employee record(s) created, `
                + `${r.failed} failed (of ${r.examined} accounts examined).`,
            );
          }
        })
        .catch((err) => console.error('[hrms:sync] Boot reconciliation failed:', err.message));
    }, EMPLOYEE_SYNC_BOOT_DELAY_MS).unref();

    console.log(
      `[hrms:sync] Portal -> HRMS sync scheduled: retry ${EMPLOYEE_SYNC_RETRY_SCHEDULE}; `
        + `reconcile ${EMPLOYEE_SYNC_RECONCILE_SCHEDULE} ${EMPLOYEE_SYNC_TIMEZONE}.`,
    );
  } else {
    console.log(
      '[hrms:sync] Background sweeps DISABLED (HRMS_EMPLOYEE_SYNC_CRON=disabled). '
        + 'Inline synchronisation on user create/update still runs; only the retry '
        + 'and reconciliation sweeps are off.',
    );
  }

  if (BUDDY_CRON_ENABLED) {
    cron.schedule(BUDDY_CRON_SCHEDULE, runBuddyRotation, { timezone: 'Asia/Kolkata' });
    // And once at boot, so a restart mid-morning does not wait for the next tick.
    runBuddyRotation();
    console.log(`[WorkQueue] Buddy rotation scheduled: ${BUDDY_CRON_SCHEDULE} Asia/Kolkata.`);
  } else {
    console.log('[WorkQueue] Buddy rotation DISABLED (WORK_QUEUE_BUDDY_CRON=disabled).');
  }

  server.listen(PORT, () => {
    // Named at boot because it decides which modules this process serves.
    console.log(describePortal());
    console.log(`[Server] Employee Portal (HRMS) backend running on port ${PORT}`);
    console.log(`[Server] Environment: ${process.env.NODE_ENV || 'development'}`);

    /**
     * SAY SO WHEN HRMS EMAIL IS OFF.
     *
     * `HRMS_MAIL_ENABLED` defaults to OFF, and being off used to be completely
     * silent: no email was sent for a leave request awaiting approval, for a
     * leave decision, or for anything else with a template, and nothing
     * anywhere said why. An approver who did not happen to notice the in-app
     * bell simply never learned that somebody had applied for leave.
     *
     * The default itself is right — outbound mail reaches people who are not
     * looking at the application and cannot be recalled, so switching it on is
     * a deployment decision. What was wrong was the silence, which let the
     * setting sit unnoticed indefinitely. One line at boot is the whole fix.
     *
     * Also warns when the switch is on but SMTP is not configured: the shared
     * mailer logs instead of sending in that case, which looks identical to
     * working from inside the application.
     */
    if (!hrmsMailEnabled()) {
      console.warn(
        '[HRMS] Outbound email is OFF. Leave approvals, decisions and every other '
          + 'HRMS inbox notification are in-app only. Set HRMS_MAIL_ENABLED=true to send them.',
      );
    } else if (!process.env.SMTP_HOST) {
      console.warn(
        '[HRMS] HRMS_MAIL_ENABLED=true but SMTP_HOST is unset — mail will be LOGGED, not sent.',
      );
    } else if (!process.env.APP_BASE_URL && !process.env.FRONTEND_URL) {
      console.warn(
        '[HRMS] HRMS mail is on but neither APP_BASE_URL nor FRONTEND_URL is set — '
          + 'the "Open" button will be omitted from every email.',
      );
    }
  });
};

// Process Error Handling
process.on('uncaughtException', (err) => {
  console.error('[Process] Uncaught Exception:', err);
  process.exit(1);
});

process.on('unhandledRejection', (err) => {
  console.error('[Process] Unhandled Rejection:', err);
  server.close(() => {
    process.exit(1);
  });
});

startServer();
