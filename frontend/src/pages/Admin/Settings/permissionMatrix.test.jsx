/**
 * Roles & Permissions (ERP page).
 *
 * The page is now a frame around two views:
 *   Portal Roles  the unified screen - roles with their users, both panels on
 *                 one matrix (./access/AccessControlPanel.jsx, tested in
 *                 ./access/AccessControlPanel.test.jsx and accessMatrix.test.js)
 *   HRMS Roles    the eight code-defined HRMS tiers, read-only (unchanged)
 *
 * These tests pin the frame: gating, which view shows, and that each view
 * loads only its own data.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

vi.mock('../../../services/admin', () => ({
  adminApi: {
    getRoles: vi.fn(),
    getUsers: vi.fn(),
    getUnifiedRegistry: vi.fn(),
    getModuleRegistry: vi.fn(),
    getHrmsRoles: vi.fn(),
    updateRole: vi.fn(),
    createRole: vi.fn(),
    deleteRole: vi.fn(),
    updateUserAccessAllPanels: vi.fn(),
  },
}));
vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: vi.fn() }, Toaster: () => null }));

import { adminApi } from '../../../services/admin';
import { PermissionMatrix } from './PermissionMatrix';
import { useAdminStore } from '../../../store/adminStore';
import { useUserStore } from '../../../store/userStore';

const REGISTRY = {
  actions: ['view', 'create', 'edit', 'delete', 'approve'],
  rules: { narrowed: {}, derived: {} },
  modules: [
    { key: 'o2d', label: 'FMS', portals: ['employee'], submodules: [
      { key: 'orders', label: 'Order Tracker', path: '/fms/o2d/orders', portals: ['employee'], actions: ['view', 'edit'] },
    ] },
    { key: 'sales', label: 'Sales Desk', portals: ['customer'], submodules: [
      { key: 'bookings', label: 'Booking Desk', path: '/sales', portals: ['customer'], actions: ['view'] },
    ] },
  ],
};
const SALES = { _id: 'r-sales', name: 'Sales', isSystem: true, grants: [], permissions: [], legacyGrants: [], userCount: 0, updatedAt: '1' };

const renderPage = () => render(<MemoryRouter><PermissionMatrix /></MemoryRouter>);

beforeEach(() => {
  vi.clearAllMocks();
  useAdminStore.setState({
    roles: [], users: [], registry: null, accessRegistry: null, accessError: null, accessUsersError: null,
    hrmsRoles: [], hrmsRolesLoading: false, error: null, loading: false,
  });
  useUserStore.setState({ user: { _id: 'me', role: 'Super Admin', permissions: ['*'] }, loading: false });
  adminApi.getRoles.mockResolvedValue([SALES]);
  adminApi.getUsers.mockResolvedValue([{ _id: 'u-n', user: 'Nidhi', email: 'n@example.com', role: 'Sales', status: 'Active', extraGrants: [] }]);
  adminApi.getUnifiedRegistry.mockResolvedValue(REGISTRY);
  adminApi.getHrmsRoles.mockResolvedValue({ roles: [] });
});

describe('gating', () => {
  it('refuses the User Permissions view to somebody who cannot manage roles', () => {
    useUserStore.setState({ user: { _id: 'u', role: 'Staff', permissions: [] }, loading: false });
    renderPage();
    expect(screen.getByText(/do not have permission to manage permissions/i)).toBeTruthy();
    expect(adminApi.getRoles).not.toHaveBeenCalled();
    expect(screen.queryAllByRole('checkbox')).toEqual([]);
  });
});

describe('the page frame', () => {
  it('opens on User Permissions: one table for both panels', async () => {
    renderPage();
    expect(screen.getByRole('heading', { name: 'User Permissions' })).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'User Permissions' }).getAttribute('aria-selected')).toBe('true');
    expect(await screen.findByRole('region', { name: 'Nidhi access' })).toBeTruthy();
    expect(screen.getAllByText('Employee Portal').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Customer Portal').length).toBeGreaterThan(0);
    expect(adminApi.getUnifiedRegistry).toHaveBeenCalledTimes(1);
    expect(adminApi.getHrmsRoles).not.toHaveBeenCalled();
  });

  it('HRMS Roles shows the read-only HRMS tiers and loads them on demand', async () => {
    renderPage();
    fireEvent.click(screen.getByRole('tab', { name: 'HRMS Roles' }));
    await waitFor(() => expect(adminApi.getHrmsRoles).toHaveBeenCalledTimes(1));
    expect(screen.getByText(/Eight built-in roles are defined in code/)).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Nidhi access' })).toBeNull();
  });
});
