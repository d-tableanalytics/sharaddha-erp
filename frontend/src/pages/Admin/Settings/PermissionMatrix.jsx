import { useEffect, useState } from 'react';

import { useAdminStore } from '../../../store/adminStore';
import { HrmsRolesPanel } from './HrmsRolesPanel';
import { AccessControlPanel } from './access/AccessControlPanel';
import { ModuleInfoButton } from '../../../components/common/ModuleInfoButton';

/**
 * Roles & Permissions (ERP / Employee Portal).
 *
 * "Portal Roles" is the unified screen, identical in the Customer Portal
 * (./access/AccessControlPanel.jsx): every role with its users, and both
 * panels' modules - ERP and Customer Portal - on one matrix, because both read
 * and write the same `roles` and `users` documents.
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
          <span className="text-slate-600">Roles &amp; Permissions</span>
        </nav>
        <div className="flex items-center gap-1.5">
          <h2 className="text-xl font-bold text-slate-900">Roles &amp; Permissions</h2>
          <ModuleInfoButton />
        </div>
        <p className="text-sm text-slate-500 mt-0.5">
          One place for both panels: set what each role can do in the ERP and the Customer Portal, and give any user extra access.
        </p>
      </div>

      <div role="tablist" aria-label="Role system" className="flex gap-1 border-b border-slate-200">
        {[
          { key: 'portal', label: 'Portal Roles' },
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
