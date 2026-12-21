export const ORGANIZATION_PERMISSIONS = {
  OWNER: [
    'org.profile.read', 'org.billing.read', 'org.dashboard.read', 'org.staff.read',
    'org.stations.read', 'org.chargers.read', 'org.tariffs.read',
    'org.reservations.read', 'org.sessions.read', 'org.invoices.read',
    'org.reports.operations.read', 'org.reports.finance.read',
  ],
  MANAGER: [
    'org.profile.read', 'org.billing.read', 'org.dashboard.read', 'org.staff.read',
    'org.stations.read', 'org.chargers.read', 'org.tariffs.read',
    'org.reservations.read', 'org.sessions.read', 'org.invoices.read',
    'org.reports.operations.read', 'org.reports.finance.read',
  ],
  OPERATOR: [
    'org.profile.read', 'org.dashboard.read', 'org.stations.read',
    'org.chargers.read', 'org.tariffs.read', 'org.reservations.read',
    'org.sessions.read', 'org.reports.operations.read',
  ],
} as const;

export type OrganizationRoleKey = keyof typeof ORGANIZATION_PERMISSIONS;
export type OrganizationPermission = typeof ORGANIZATION_PERMISSIONS[OrganizationRoleKey][number];
export type OrganizationAccess = {
  organizationId: string;
  memberId: string;
  role: OrganizationRoleKey;
  accessScope: 'ALL_STATIONS' | 'ASSIGNED_STATIONS';
  stationIds: string[] | null;
};
