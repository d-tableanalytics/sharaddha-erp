import { useEffect, useState } from 'react';

import { useAdminStore } from '../../../store/adminStore';
import { HrmsRolesPanel } from './HrmsRolesPanel';
import { AccessControlPanel } from './access/AccessControlPanel';
import { KeyRound } from 'lucide-react';
import { TitleTile } from './access/accessUi';
import { ModuleInfoButton } from '../../../components/common/ModuleInfoButton';

/**
 * Roles & Permissions (ERP / Employee Portal).
 *
 * "User Permissions" is the unified screen, identical in the Customer Portal
 * (./access/AccessControlPanel.jsx): pick an account and tick what it can open
 * and do in both panels, because both read and write the same `users`
 * documents.
 *
 * "HRMS Roles" is unchanged: the eight code-defined HRMS tiers, read-only.
 */
export const PermissionMatrix = () => {
  const { hrmsRoles, hrmsRolesLoading, fetchHrmsRoles, error } = useAdminStore();
  /** 'portal' (roles & users, both panels) or 'hrms' (the eight code-defined roles). */
  const [view, setView] = useState('portal');

  useEffect(() => {
    if (view === 'hrms') fetchHrmsRoles();
  }, [view, fetchHrmsRoles]);

  return (
    <div className="flex flex-col gap-5">
      <div>
        <nav aria-label="Breadcrumb" className="text-[11px] font-semibold text-slate-400 mb-1.5">
          Administration <span className="mx-1 text-slate-300">/</span>
          <span className="text-slate-600">User Permissions</span>
        </nav>
        <div className="flex items-center gap-3">
          <TitleTile icon={KeyRound} />
          <div className="flex items-center gap-1.5">
            <h2 className="text-xl font-bold text-slate-900">User Permissions</h2>
            <ModuleInfoButton />
          </div>
        </div>
        <p className="text-sm text-slate-500 mt-1">
          Choose a user and tick what they can open and do in the Employee Portal and the Customer Portal.
        </p>
      </div>

      <div role="tablist" aria-label="Role system" className="flex gap-1 border-b border-slate-200">
        {[
          { key: 'portal', label: 'User Permissions' },
          { key: 'hrms', label: 'HRMS Roles' },
        ].map((t) => (
          <button
            key={t.key}
            type="button"
            role="tab"
            aria-selected={view === t.key}
            onClick={() => setView(t.key)}
            className={`px-3 py-2 text-sm font-semibold border-b-2 -mb-px transition-colors ${
              view === t.key ? 'border-primary-600 text-primary-700' : 'border-transparent text-slate-500 hover:text-slate-700'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {view === 'hrms' ? (
        <HrmsRolesPanel
          data={{ roles: hrmsRoles }}
          loading={hrmsRolesLoading}
          error={hrmsRoles.length === 0 ? error : null}
        />
      ) : (
        <AccessControlPanel />
      )}
    </div>
  );
};

export default PermissionMatrix;
