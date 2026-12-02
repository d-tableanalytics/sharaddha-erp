/**
 * The view-only audit, run automatically.
 *
 * `scripts/verify-view-only.js` is the real check; this is what makes it run
 * under `npm test` instead of only when somebody remembers the command. The
 * script that nobody runs is the script that is already failing.
 *
 * See its header for what it proves and how. In short: a View tick must
 * authorise no write anywhere, and a View tick on a SCREEN must authorise at
 * least one read - the two halves of "View only means view only, and View
 * shows the data".
 */

import test, { describe } from 'node:test';
import assert from 'node:assert/strict';

import { auditViewOnly } from '../scripts/verify-view-only.js';

describe('view-only verification', () => {
  const { failures, sharedWrites, cells } = auditViewOnly();

  test('a View tick authorises no write, and every View screen can read', () => {
    assert.deepEqual(failures, []);
  });

  test('the audit actually looked at something', () => {
    assert.ok(cells.length > 10, `only ${cells.length} cells scanned`);
  });

  /**
   * This portal serves none of the cells whose write actions still share a
   * key - they are all Customer Portal inventory and booking screens. Pinned
   * as empty so one appearing here is noticed.
   */
  test('no cell this portal serves spells two write actions with one key', () => {
    assert.deepEqual(sharedWrites, []);
  });
});
