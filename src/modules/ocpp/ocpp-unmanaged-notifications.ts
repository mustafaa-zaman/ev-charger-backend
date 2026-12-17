/** OCPP 2.0.1 charger-originated notifications for optional functional blocks
 * (smart charging, display, monitoring, ISO 15118, firmware publishing). They
 * are authenticated and audited; the CSMS does not act on them, so requests that
 * need a decision get the spec's declining status instead of NotSupported. */
export const UNMANAGED_201_NOTIFICATIONS: Record<string, Record<string, unknown>> = {
  ClearedChargingLimit: {},
  NotifyChargingLimit: {},
  NotifyCustomerInformation: {},
  NotifyDisplayMessages: {},
  NotifyMonitoringReport: {},
  PublishFirmwareStatusNotification: {},
  ReportChargingProfiles: {},
  NotifyEVChargingNeeds: { status: 'Rejected' },
  NotifyEVChargingSchedule: { status: 'Rejected' },
  GetCertificateStatus: { status: 'Failed' },
  Get15118EVCertificate: { status: 'Failed', exiResponse: '' },
};
