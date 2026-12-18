# OCPP-2.0.1_edition4_part5_certification_profiles

> Extracted text from `OCPP-2.0.1_edition4_part5_certification_profiles.pdf`; source has 54 pages. Page markers preserve source locations.


## Page 1

OCPP 2.0.1
Part 5 - Certification Profiles
Edition 4, 2025-12-03


## Page 2

Table of Contents
Disclaimer. . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . 1
Version History. . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . 2
1. Introduction & Reading Guide. . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . 3
2. Certification profiles . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . 4
3. Features. . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . 7
3.1. Optional feature list for charging station. . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . 8
3.2. Optional feature list for CSMS . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . 11
4. List of test cases . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . 13
4.1. Introduction. . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . 13
4.2. Test Cases Core. . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . 13
4.3. Test Cases Advanced Security. . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . 41
4.4. Test Cases Smart Charging . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . 42
4.5. Test Cases ISO 15118 Support. . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . 44
5. OCPP 2.0.1 Mandatory Controller components per profile. . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . 47
6. Appendix A: additional questions for the Protocol Implementation Conformance Statement . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . 48
6.1. Questions for Charging Stations . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . 48
6.2. Questions for CSMSs. . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . 48
7. Appendix B: Hardware feature set. . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . 49
8. Appendix C: Features vs. OCPP use cases. . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . 50


## Page 3

Edition 4, 2025-12-03
Disclaimer
Copyright © 2010 – 2025 Open Charge Alliance. All rights reserved.
This document is made available under the *Creative Commons Attribution-NoDerivatives 4.0 International Public License*
(https://creativecommons.org/licenses/by-nd/4.0/legalcode).
OCPP 2.0.1 Edition 4 - © Open Charge Alliance 2025 1/52 Part 5 - Certification Profiles


## Page 4

Edition 4, 2025-12-03
Version History
Version Date Description
2.0.1 Edition 4 2025-12-03 OCPP 2.0.1 Edition 4. All errata from OCPP 2.0.1 Part 5 until and
including Errata 2025-11 have been merged into this version of
the specification. In this edition all certification profiles are
available.
2.0.1 Edition 3 2024-05-06 OCPP 2.0.1 Edition 3. All errata from OCPP 2.0.1 Part 5 until and
including Errata 2024-04 have been merged into this version of
the specification. In this edition all certification profiles are
available.
2.0.1 2023-06-30 Release for Core & Advanced Security
OCPP 2.0.1 Edition 4 - © Open Charge Alliance 2025 2/52 Part 5 - Certification Profiles


## Page 5

Edition 4, 2025-12-03
Chapter 1. Introduction & Reading Guide
This document describes the certification profiles for OCPP 2.0.1. These profiles are sets of use cases that can be certified via the
Open Charge Alliance. This document contains the details on what is part of the OCPP 2.0.1 Certification. This document contains:
• The certification profiles and an overview of the functionality per profile.
• The list of optional features. This list contains specific functionality that is not mandatory for certification, but which can
optionally be certified.
• The list of test cases for each of the certification profiles.
• The overview of the controller components that must be implemented per profile for certification testing.
For clarity: in the context of the OCPP Certification Program, the term test case refers to a sequence of messages for testing a use
case from OCPP. The term feature refers to a functionality, that can be tested with one or more test cases (see Features for a more
detailed explanation). Instead of making specific test cases mandatory or optional, the certification program for OCPP 2.0.1 works
with features that are optional. Depending on whether the System Under Test (SUT) has implemented a feature, the test case(s)
that belong to this feature, must be successfully passed or not.
Figure 1. Link between different OCPP Documents in OCPP Certification Program
OCPP 2.0.1 Edition 4 - © Open Charge Alliance 2025 3/52 Part 5 - Certification Profiles


## Page 6

Edition 4, 2025-12-03
Chapter 2. Certification profiles
The OCPP protocol has been designed to support a wide variety of charging stations ranging from simple AC home chargers to
advanced DC hyperchargers and megawatt chargers. It will be obvious that these charging stations and associated CSMSs will
have very different capabilities. As a result it does not make sense to require every vendor to certify for the full OCPP functionality,
when only subset is needed for the specific application.
The OCPP certification is built around certification profiles that describe a set of supported functions. A full OCPP certification
comprises all certification profiles, but it is possible to get certified for a subset, since not all OCPP functionality may be needed for
some vendors.
The OCPP "Core" profile must always be present. It contains the basic OCPP functionality. On top of that other profiles can be
added to the certification. These profiles are independent of each other, the only exception being the "ISO 15118 support" profile,
which requires a number of "Advanced security" and "Smart charging" test cases to be implemented.
The following table lists the certification profiles and an overview of the functionality per profile:
Table 1. Certification profiles
OCPP 2.0.1 Edition 4 - © Open Charge Alliance 2025 4/52 Part 5 - Certification Profiles


## Page 7

Edition 4, 2025-12-03
Certification Profile Description
Core Basic Authentication
TLS - server-side certificate
Update Charging Station Password for HTTP Basic Authentication
Security Event Notification
Booting a Charging Station
Configuring a Charging Station
Resetting a Charging Station / EVSE
Authorization incl. GroupId
Stop Transaction with a Master Pass
Local start transaction - Cable plugin first & Authorization first
Start / Stop transaction options
Disconnect cable on EV-side
Check Transaction status
Remote start / stop transaction
Remote unlock Connector
Remote Trigger
Change Availability - Charging Station / EVSE / Connector
Clock-aligned Meter & Sampled Meter Values
Install CA certificates
Retrieve & delete certificates from Charging Station
AdditionalRootCertificateCheck
Retrieve Log Information
Get / Clear Customer Information
Secure Firmware Update
Store / Clear Authorization Data in Authorization Cache
Authorization through authorization cache
Local Authorization List Management
Authorization through local authorization list
Send / Get Local Authorization List
Advanced Device Management
Get /Monitoring report
Set Monitoring Base
Set Variable Monitoring
Set Monitoring Level
Get Custom Report
Clear / Remove Monitoring
Event Notification
Advanced User Interface
Set / Get Display Message
Clear a Display Message
Show EV Driver Running / Final Total Cost During / After Charging
Show EV Driver-specific Tariff Information
Update Tariff Information During Transaction
Configure Fallback Tariff Information & Total Cost Message
Reservation
Reserve a specific EVSE
Reserve an unspecified EVSE
Reserve a connector with a specific type
Reservations using GroupIdToken
Cancel reservation of an EVSE
OCPP 2.0.1 Edition 4 - © Open Charge Alliance 2025 5/52 Part 5 - Certification Profiles


## Page 8

Edition 4, 2025-12-03
Certification Profile Description
Advanced Security TLS - Client-side certificate
Update Charging Station Certificate
Upgrade Charging Station Security Profile
Smart Charging Set charging profile
Remote start transaction with charging profile
Get Composite Schedule
Get Charging Profile
Clear Charging Profile
ISO 15118 support ISO 15118 Certificate Management:
Update Charging Station Certificate
(Contract) Certificate Installation / Update EV
Get Certificate Status
Install V2G / MO CA certificates
Retrieve V2G / MO certificates from Charging Station
Delete a certificate from a Charging Station
ISO 15118 EIM / PnC Authorization:
Authorization using External Identification Means
Authorization using Contract Certificates
ISO 15118 Smart Charging:
Set charging profile
Remote start transaction with charging profile
Get Composite Schedule
Get Charging Profile
Clear Charging Profile
Renegotiating a Charging Schedule
ISO 15118 signed meter values
OCPP 2.0.1 Edition 4 - © Open Charge Alliance 2025 6/52 Part 5 - Certification Profiles


## Page 9

Edition 4, 2025-12-03
Chapter 3. Features
The concept of certification profiles is not enough to cover the variety in OCPP implementations. The OCPP specification contains
many optional features, often in the form of optional message fields or configuration variables, that a vendor can use to support
advanced functions. Whereas the certification profiles determine which OCPP functionality is implemented, the features describe
how much of a certain functionality in a profile has been implemented.
A Test System uses the features to determine which test cases have to be executed for a charging station or CSMS. For example,
the set of TxStartPoints that a charging station supports, has a big impact on the execution of certain test cases. The behavior of a
charging station that starts a transaction based on a successful authorization is different from a charging station that starts a
transaction as soon as a cable is connected. Similarly, a CSMS that only controls DC fast chargers will not need functionality to
unlock a cable at the charging station. For such a CSMS the vendor may decide to not implement the feature Support for unlocking
connector.
In most cases a feature corresponds the existence of a configuration variable or its value.
OCPP 2.0.1 Edition 4 - © Open Charge Alliance 2025 7/52 Part 5 - Certification Profiles


## Page 10

Edition 4, 2025-12-03
3.1. Optional feature list for charging station
The following table lists the optional features. These are features that are not mandatory to implement within a certification profile.
Where applicable the associated configuration variable is mentioned in parenthesis.
Table 2. Optional features for charging stations
Id Feature Charging Station
Core
C-01 Support for offline authorization of transactions Conditional.
Supporting this feature depends
on whether at least one of the
following feature combinations
is supported;
- Certification Profile: Local
Authorization List Management
AND at least one of the
following local authorization
options; C-30 or C-31 or C-32
- C-02: Support for allowing
offline authorization for
unknown ids AND at least one
of the following local
authorization options; C-30 or
C-31 or C-32 or C-33 or C-34
- C-49: Authorization Cache
AND at least one of the
following local authorization
options; C-30 or C-31 or C-32
- C-35: Local Authorization -
NoAuthorization - start
(Because there is no
authorization, no local
authorization mechanism is
needed.)
C-02 Support for allowing Offline Authorization for Unknown Ids Optional
(OfflineTxForUnknownIdEnabled)
C-03 Support for maximizing energy for invalid ids (MaxEnergyOnInvalidId) Optional
C-04 Support to limit StatusNotifications (MinimumStatusDuration) Optional
C-06 Authorization status after cable disconnected on EV side (At least one of the suboptions
(StopTxOnEVSideDisconnect) below is required)
C-06.1 Support for maintaining authorization when cable disconnected on EV side Optional
C-06.2 Support for not maintaining authorization when cable disconnected on EV side Optional
C-07 Support for using a Master Pass for charging stations with UI Optional
(MasterPassGroupId)
C-08 Support for using a Master Pass for charging stations without UI Optional
(MasterPassGroupId)
C-09 Supported Transaction Start points (TxStartPoint) (At least one of the suboptions
below is required)
C-09.1 Start transaction options - EVConnected Optional
C-09.2 Start transaction options - Authorized Optional
C-09.3 Start transaction options - DataSigned Optional
C-09.4 Start transaction options - PowerPathClosed Optional
C-09.5 Start transaction options - EnergyTransfer Optional
C-09.6 Start transaction options - ParkingBayOccupancy Optional
C-10 Supported Transaction Stop points (TxStopPoint) (At least one of the suboptions
below is required)
C-10.1 Stop transaction options - EVConnected Optional
C-10.2 Stop transaction options - Authorized Optional
C-10.3 Stop transaction options - PowerPathClosed Optional
OCPP 2.0.1 Edition 4 - © Open Charge Alliance 2025 8/52 Part 5 - Certification Profiles


## Page 11

Edition 4, 2025-12-03
Id Feature Charging Station
C-10.4 Stop transaction options - EnergyTransfer Optional
C-10.5 Stop transaction options - ParkingBayOccupancy Optional
C-12 Unlocking of connector when cable disconnected on EV side (At least one of the suboptions
(UnlockOnEVSideDisconnect) below is required)
C-12.1 Support for unlocking connector when cable disconnected on EV side Optional
C-12.2 Support for not unlocking when cable disconnected on EV side Optional
C-13 Support for Reset per EVSE (AllowReset) Optional
C-14 Support for retrieving / deleting CustomerInformation - CustomerIdentifier Optional
C-20 Allowing New Sessions Pending a FirmwareUpdate Optional
(AllowNewSessionsPendingFirmwareUpdate )
C-21 Support for queuing all or only Transaction related messages until they are Optional
delivered to the CSMS (QueueAllMessages)
Time related settings
C-23 Supported time sources (TimeSource) { list } at least Heartbeat
C-25 Support for setting a TimeOffset (TimeOffset) Optional
C-26 Support for setting the TimeZone (TimeZone) Optional
C-28 Toggle sending clock aligned meter values when a transaction is ongoing / Idle Optional
(AlignedDataSendDuringIdle)
C-29 TriggerMessage (Select all supported
suboptions)
C-29.1 Trigger message - MeterValues Optional
C-29.2 Trigger message - TransactionEvent Optional
C-29.3 Trigger message - LogStatusNotification Optional
C-29.4 Trigger message - FirmwareStatusNotification Optional
C-29.5 Trigger message - StatusNotification Optional
C-29.6 Trigger message - BootNotification Optional
Authorization options for local start
C-30 Authorization - using RFID ISO14443 Optional
C-31 Authorization - using RFID ISO15693 Optional
C-32 Authorization - using KeyCode Optional
C-33 Authorization - using locally generated id Optional
C-34 Authorization - MacAddress Optional
C-35 Authorization - NoAuthorization Optional
Authorization options for remote start (mandatory to support at least one)
C-36 Authorization - using RFID ISO14443 Optional
C-37 Authorization - using RFID ISO15693 Optional
C-38 Authorization - using centrally, in the CSMS (or other server) generated id Optional
C-39 Authorization - NoAuthorization Optional
C-40 Supported MeterValue Measurands (Please fill in the following
fields)
C-40.1 SampledTxStartedMeasurands { list of supported } at least one
C-40.2 SampledTxUpdatedMeasurands { list of supported } at least one
C-40.3 SampledTxEndedMeasurands { list of supported } at least one
C-40.4 AlignedDataMeasurands { list of supported } at least one
C-40.5 AlignedDataTxEndedMeasurands { list of supported } at least one
OCPP 2.0.1 Edition 4 - © Open Charge Alliance 2025 9/52 Part 5 - Certification Profiles


## Page 12

Edition 4, 2025-12-03
Id Feature Charging Station
C-41 Supported Cipher Suites { list of cipher suites } → at
least one of
TLS_ECDHE_ECDSA_WITH_AES
_128_GCM_SHA256
TLS_ECDHE_ECDSA_WITH_AES
_256_GCM_SHA384
OR
TLS_RSA_WITH_AES_128_GCM
_SHA256
TLS_RSA_WITH_AES_256_GCM
_SHA384
C-42 Signed Metervalues (SampledDataSignReadings) Optional
C-43 Install Firmware with ongoing transaction(s) Optional
C-47 Support for falling back to default OCPP reconnection mechanism when Optional
NetworkConnection profile connection has failed
C-48 Authorization of remote start (AuthorizeRemoteStart) (At least one of the suboptions
below is required)
C-48.1 Option for authorization in case of a remote start Optional
C-48.2 Option for no authorization in case of a remote start Optional
C-58 Option for disabling remote authorization (DisableRemoteAuthorization) Optional
C-49 Authorization Cache (AuthCacheEnabled) Optional
C-59 Option for disabling remote authorization for cached invalid idTokens Optional
(AuthCacheDisablePostAuthorize)
C-51 Configurable TxStartPoint Optional
C-52 Configurable TxStopPoint Optional
C-53 Support for lifetime cached token (AuthCacheLifeTime) Optional
C-54 Supported policies for replacing cached entries (AuthCachePolicy) { list of supported } at least one
C-56 Support for providing the SummaryInventory Optional
C-57 Support for cancelling ongoing log file upload Optional
C-60 Support for cancelling ongoing firmware update Optional
C-61 Security Profile 1 - Unsecured Transport with Basic Authentication Optional
Authorization options for local stop
C-70 Authorization - using RFID ISO14443 Optional
C-71 Authorization - using RFID ISO15693 Optional
C-72 Authorization - using KeyCode Optional
C-75 Authorization - NoAuthorization Optional
Reservation
R-0 Support for Reservation Optional
R-1 Support for reservations of connectorType Conditional.
Supporting this feature depends
on whether at least one
connectorType is supported
that is part of the
ConnectorEnumType list from
part 2 specification.
R-2 Support for reservation of unspecified EVSE (ReservationNonEvseSpecific) Optional
R-3 Support for disabling Reservations (ReservationEnabled) Optional
Advanced Device Management
DM-0 Support for Advanced Device Management Optional
DM-3 Queue notifyEventRequest messages for specific severities Optional
(OfflineMonitoringEventQueuingSeverity)
Local Authorization List Management
LA-0 Support for Local Authorization List Management Optional
LA-1 Authorization list support (LocalAuthListEnabled) Optional
OCPP 2.0.1 Edition 4 - © Open Charge Alliance 2025 10/52 Part 5 - Certification Profiles


## Page 13

Edition 4, 2025-12-03
Id Feature Charging Station
LA-3 Option for disabling remote authorization for invalid idTokens stored at the Local Optional
Authorization List (LocalAuthListDisablePostAuthorize)
Advanced User Interface
UI-0 Support for Advanced User Interface Optional
UI-1 Supported message priorities (DisplayMessageSupportedPriorities) (At least one of the suboptions
below is required, if UI-0 is
supported)
UI-1.1 AlwaysFront Optional
UI-1.2 InFront Optional
UI-1.3 NormalCycle Optional
UI-2 Supported message formats (DisplayMessageSupportedFormats) (At least one of the suboptions
below is required, if UI-0 is
supported)
UI-2.1 ASCII Optional
UI-2.2 HTML Optional
UI-2.3 URI Optional
UI-2.4 UTF8 Optional
Advanced Security
AS-2 Additional root certificate check mechanism implemented Optional
(AdditionalRootCertificateCheck)
AS-3 Update Charging Station Certificate - CertificateSignedRequest Timeout Optional
(CertSigningWaitMinimum,CertSigningRepeatTimes)
AS-4 Security downgrades from profile 3 to 2 (AllowSecurityProfileDowngrade) (At least one of the suboptions
below is required)
AS-4.1 Support for disallowing security downgrades from profile 3 to 2 Optional
AS-4.2 Support for allowing security downgrades from profile 3 to 2 Optional
Smart Charging
SC-2 Supported charging rate units (ChargingScheduleChargingRateUnit) (Select all supported
suboptions)
SC-2.1 A Optional
SC-2.2 W Optional
ISO 15118 support
ISO-4 Support for retrieving / deleting CustomerInformation - CustomerCertificate Optional
ISO-5 Charging Station can provide a contract certificate that it cannot validate to the Optional
CSMS (CentralContractValidationAllowed)
3.2. Optional feature list for CSMS
The features of a CSMS are not determined by configuration variables. Features in the list below are allowed not to be supported by
a CSMS.
Table 3. Optional features for CSMS
Id Feature CSMS
Core
C-11 Support for unlocking connector for charging station with detachable cable Optional
(UnlockConnector message).
C-13 Support for Reset per EVSE Optional
C-14 Support for retrieving / deleting CustomerInformation - CustomerIdentifier Optional
C-15 Support for scheduled firmware updates Optional
C-16 Support for checking the TransactionStatus Optional
C-17 Support for retrieving the ConfigurationInventory Optional
OCPP 2.0.1 Edition 4 - © Open Charge Alliance 2025 11/52 Part 5 - Certification Profiles


## Page 14

Edition 4, 2025-12-03
Id Feature CSMS
C-29 TriggerMessage (Select all supported
suboptions)
C-29.1 Trigger message - MeterValues Optional
C-29.2 Trigger message - TransactionEvent Optional
C-29.3 Trigger message - LogStatusNotification Optional
C-29.4 Trigger message - FirmwareStatusNotification Optional
C-29.5 Trigger message - StatusNotification Optional
Authorization options for local start
C-30 Authorization - using RFID ISO14443 Required
C-31 Authorization - using RFID ISO15693 Required
C-32 Authorization - using KeyCode Optional
C-33 Authorization - using locally generated id Optional
C-34 Authorization - MacAddress Optional
C-35 Authorization - NoAuthorization Required
Authorization options for remote start (mandatory to support at least one)
C-36 Authorization - using RFID ISO14443 Required
C-37 Authorization - using RFID ISO15693 Required
C-38 Authorization - using centrally, in the CSMS (or other server) generated id Optional
C-39 Authorization - NoAuthorization Optional
C-44 Support for sending a BootNotification Pending before Accepting Optional
C-45 Support for Multiple elements GetVariablesRequest Optional
C-46 Support for Multiple elements SetVariablesRequest Optional
C-50 GetBaseReport - FullInventory (At least one of the suboptions
below is required)
C-50.1 GetBaseReport - FullInventory - During onboarding Optional
C-50.2 GetBaseReport - FullInventory - Manual trigger Optional
C-61 Security Profile 1 - Unsecured Transport with Basic Authentication Optional
Reservation
R-0 Support for Reservation Optional
R-1 Support for reservations of connectorType Optional
R-2 Support for reservations of unspecified EVSE Optional
Local Authorization List Management
LA-0 Support for Local Authorization List Management Optional
LA-2 Support for GetLocalListVersion Optional
Advanced Device Management
DM-0 Support for Advanced Device Management Optional
Advanced User Interface
UI-0 Support for Advanced User Interface Optional
Advanced Security
No optional features for this profile
Smart Charging
SC-4 Support for TxDefaultProfile on EVSEID #0 Optional
ISO 15118 support
ISO-4 Support for retrieving / deleting CustomerInformation - CustomerCertificate Optional
OCPP 2.0.1 Edition 4 - © Open Charge Alliance 2025 12/52 Part 5 - Certification Profiles


## Page 15

Edition 4, 2025-12-03
Chapter 4. List of test cases
4.1. Introduction
This table lists the test cases that are part of the OCPP Certification program. For each of the test cases, the columns "Conf. Test for Charging Station" and "Conf. Test for CSMS" indicate
whether the test case is mandatory or not within a Certification Profile. The abbreviations have the following meaning:
• M = Mandatory . This means that IF you implement the certification profile this test case belongs to, you MUST successfully pass this test case.
• C = Conditional. This means that IF you meet a condition, you MUST pass this test case. Most conditions refer to the optional features that are listed in the Features.
4.2. Test Cases Core
Related features
TC Id OCPP Compliance Testing Tool scenario Conf. Test Conf. test Condition / remark Feature no. Feature
for for CSMS
Charging
Station
Basic Authentication
TC_A_01 Valid username/password combination M M
TC_A_02 Username does not equal ChargingStationId M
TC_A_03 Invalid password M
Update Charging Station Password for HTTP
Basic Authentication
TC_A_09 Accepted M M
TC_A_10 Rejected M M
TLS - server-side certificate
TC_A_04 Valid certificate M M
TC_A_05 Invalid certificate M
TC_A_06 TLS version too low M M
Upgrade Charging Station Security Profile
TC_A_19 Accepted C C C-61 OR Advanced
Security
OCPP 2.0.1 Edition 4 - © Open Charge Alliance 2025 13/52 Part 5 - Certification Profiles


## Page 16

Edition 4, 2025-12-03
Related features
TC_A_20 No valid CSMSRootCertificate installed C If the last CSMSRootCertificate can be AQ-1 and C-61 Can the last CSMSRootCertificate
removed and Security Profile 1 is supported. be removed?
Security Profile 1 - Unsecured
Transport with Basic
Authentication
TC_A_22 Downgrade security profile - Rejected M
Cold Boot Charging Station
TC_B_01 Accepted M M
TC_B_02 Pending M C CSMS: If Pending mechanism is implemented C-44 BootNotification Pending
TC_B_03 Rejected M
TC_B_30 Pending/Rejected - SecurityError M C For CSMS: if CSMS can be configured to first C-44 or NOT AQ-16 BootNotification Pending or
respond to a BootNotificationRequest with Does the CSMS reject unknown
status Pending or Rejected Charging Stations during
websocket connection setup?
TC_B_31 Pending/Rejected - TriggerMessage C For CSMS: if CSMS can be configured to first C-44 or NOT AQ-16 BootNotification Pending or
respond to a BootNotificationRequest with Does the CSMS reject unknown
status Pending or Rejected Charging Stations during
websocket connection setup?
Status change during offline period
TC_B_51 > Offline Threshold M
TC_B_52 < Offline Threshold M
Get Variables
TC_B_06 single value M M
TC_B_07 multiple values M C If the CSMS supports multiple elements in a C-45 multiple values elements
GetVariablesRequest GetVariablesRequest
TC_B_32 Unknown component M
TC_B_33 Unknown variable M
TC_B_34 Not supported attribute type M
Set Variables
TC_B_09 single value M M
TC_B_10 multiple values M C If the CSMS supports multiple elements in a C-46 multiple values elements
SetVariablesRequest SetVariablesRequest
TC_B_35 Unknown component M
TC_B_36 Unknown variable M
TC_B_37 Not supported attribute type M
TC_B_11 invalidly formatted values M
OCPP 2.0.1 Edition 4 - © Open Charge Alliance 2025 14/52 Part 5 - Certification Profiles


## Page 17

Edition 4, 2025-12-03
Related features
TC_B_39 Read-only M
Get Base Report
TC_B_12 ConfigurationInventory M C C-17 OR DM-0 ConfigurationInventory
TC_B_13 FullInventory M C C-50.2 GetBaseReport - FullInventory -
Manual trigger
TC_B_14 SummaryInventory C C-56 OR DM-0
TC_B_15 Not Supported base report C For CS: If reportBase SummaryInventory is not Not C-56
supported. This is the case when Certification
Profile Advanced Device Management is not
supported.
TC_B_53 Test mandatory DM variables via FullInventory M
Reset Charging Station
TC_B_20 Without ongoing transaction - OnIdle M M
TC_B_21 With Ongoing Transaction - OnIdle M M
TC_B_22 With Ongoing Transaction - Immediate M M
TC_B_23 Unavailable persists reset M
TC_B_41 With multiple ongoing transactions - OnIdle C For CS: if no. of EVSEs > 1 HFS-8 > 1
Reset EVSE
TC_B_25 Without ongoing transaction C C C-13 Reset per EVSE
TC_B_26 With Ongoing Transaction - OnIdle C C C-13 Reset per EVSE
TC_B_27 With Ongoing Transaction - Immediate C C C-13 Reset per EVSE
TC_B_28 Not Supported C For CS: Charging Station does not support NOT C-13 Reset per EVSE
resetting an individual EVSE
TC_B_29 With ongoing transaction - Not Supported C For CS: Charging Station does not support NOT C-13 Reset per EVSE
resetting an individual EVSE
Set new NetworkConnectionProfile
TC_B_42 Accepted M
TC_B_43 Rejected M
TC_B_44 Failed M
Migrate to new ConnectionProfile
TC_B_45 Success - Same CSMS Root M For CS: at least two configuration slots for
networkConnectionProfiles must be supported
TC_B_46 Fallback mechanism - Same CSMS Root M For CS: at least two configuration slots for
networkConnectionProfiles must be supported
OCPP 2.0.1 Edition 4 - © Open Charge Alliance 2025 15/52 Part 5 - Certification Profiles


## Page 18

Edition 4, 2025-12-03
Related features
TC_B_47 Fallback after C For CS: at least two configuration slots for AS-2 and C-47 Additional Root Certificate check
NetworkProfileConnectionAttempts per networkConnectionProfiles must be supported mechanism implemented &
NetworkConfigurationPriority failed - New Reconnect after
CSMS Root - New CSMS NetworkProfileConnectionAttempt
s
TC_B_49 Fallback after C For CS: at least two configuration slots for C-47 Reconnect after
NetworkProfileConnectionAttempts per networkConnectionProfiles must be supported NetworkProfileConnectionAttempt
NetworkConfigurationPriority failed - Same s
CSMS Root
TC_B_50 Success - New CSMS Root - New CSMS M For CS: at least two configuration slots for
networkConnectionProfiles must be supported
Network Reconnection
TC_B_57 After connection loss M
TC_B_58 WebSocket Subprotocol negotiation M
Local start transaction
TC_C_02 Authorization Invalid/Unknown C M Charging Station: (C-30 or C-31 or C-32) Local Authorization - using RFID
- The Charging Station supports at least one of and NOT AQ-2 ISO14443 / RFID ISO15693 /
the following local start authorization options KeyCode and
C-30, C-31, C-32 Does the Charging Station have a
- The Charging Station does NOT have a cable cable lock, which prevents the EV
lock that prevents the EV driver to connect the driver to connect the EV and EVSE
EV and EVSE before authorization. before authorization?
TC_C_06 Authorization Blocked C M For CS: NOT AQ-2 and (C-30 or Local Authorization - using RFID
- The Charging Station supports at least one of C-31 or C-32) ISO14443 / RFID ISO15693 /
the following local start authorization options: KeyCode
C-30, C-31, C-32
- The Charging Station does NOT have a cable
lock, which prevents the EV driver to connect
the EV and EVSE
before authorization.
TC_C_07 Authorization Expired C M For CS: NOT AQ-2 and (C-30 or Local Authorization - using RFID
- The Charging Station supports at least one of C-31 or C-32) ISO14443 / RFID ISO15693 /
the following local start authorization options : KeyCode
C-30, C-31, C-32
- The Charging Station does NOT have a cable
lock, which prevents the EV driver to connect
the EV and EVSE
before authorization.
OCPP 2.0.1 Edition 4 - © Open Charge Alliance 2025 16/52 Part 5 - Certification Profiles


## Page 19

Edition 4, 2025-12-03
Related features
TC_E_38 EV not ready C M For CS: not supporting start transaction NOT C-09.5 and NOT Start transaction options -
options EnergyTransfer Product Subtype EnergyTransfer
"Mode 1/2-only
Charging Station"
TC_C_56 Authorization Unknown C Charging Station: (C-30 or C-31 or C-32) Local Authorization - using RFID
- The Charging Station supports at least one of and NOT AQ-2 ISO14443 / RFID ISO15693 /
the following local start authorization options: KeyCode
C-30, C-31, C-32
TC_C_05 Authorization invalid - Cable lock C For CS: (C-30 or C-31 or C-32) Local Authorization - using RFID
- The Charging Station has a cable lock, which and AQ-2 ISO14443 / RFID ISO15693 /
prevents the EV driver to connect the EV and KeyCode
EVSE before authorization.
- The Charging Station supports at least one of
the following local start authorization options
C-30, C-31, C-32
- The Charging Station does NOT have the
following configuration: TxStartPoint ReadOnly
AND value Authorized is NOT set.
Local Stop Transaction
TC_C_04 Different idToken C Charging Station: C-70 or C-71 or C-72 Local Authorization - using RFID
- The Charging Station supports at least one of ISO14443 / RFID ISO15693 /
the following local start authorization options: KeyCode
C-70, C-71, C-72
TC_E_06 Accepted C The Charging Station supports E07 Transaction C-70 or C-71 or C-72 or Local Authorization - using RFID
locally stopped by IdToken with at least one of C-75 ISO14443 / RFID ISO15693 /
the following local start authorization options: KeyCode / NoAuthorization
C-70, C-71, C-72, C-75
Authorization by GroupId
TC_C_39 Success C M For CS: the Charging Station supports at least (C-30 and C-70) or (C- Local Authorization - using RFID
one of the following local start authorization 31 and C-71) or (C-32 ISO14443 / RFID ISO15693 /
options: C-30, C-31, C-32 and C-72) KeyCode
TC_C_45 Master pass - Not able to start transaction + C For CS: the Charging Station supports at least ((C-30 and C-70) or (C- Local Authorization - using RFID
groupId one of the following local start authorization 31 and C-71) or (C-32 ISO14443 / RFID ISO15693 /
options: C-30, C-31, C-32 and Master Pass and C-72)) AND (C-07 KeyCode and Master Pass
OR C-08)
TC_C_42 Not stopped by GroupId C For CS: the Charging Station supports at least (C-30 and C-70) or (C- Local Authorization - using RFID
one of the following local start authorization 31 and C-71) or (C-32 ISO14443 / RFID ISO15693 /
options: C-30, C-31, C-32 and C-72) KeyCode
Offline Authorization
OCPP 2.0.1 Edition 4 - © Open Charge Alliance 2025 17/52 Part 5 - Certification Profiles


## Page 20

Edition 4, 2025-12-03
Related features
TC_C_26 Unknown Id C If the feature Unknown Offline Authorization is C-02 and (C-30 or C-31 Unknown Offline Authorization
supported AND the Charging Station supports or C-32 or C-33 or C-
at least one of the following local start 34)
authorization options: C-30, C-31, C-32, C-33, C-
34
Stop Transaction with a Master Pass
TC_C_47 With UI - All transactions C M CS: If the feature Master Pass with UI is C-07 and (C-70 or C-71 Master Pass - With UI
supported AND the Charging Station supports or C-72)
at least one of the following local start
authorization options: C-70, C-71, C-72
TC_C_48 With UI - With UI - Specific transactions C M CS: If the feature Master Pass with UI is C-07 and (C-70 or C-71 Master Pass - With UI
supported AND the Charging Station supports or C-72)
at least one of the following local start
authorization options: C-70, C-71, C-72
TC_C_49 Without UI C M CS: If the feature Master Pass with UI is C-08 and (C-70 or C-71 Master Pass - Without UI
supported AND the Charging Station supports or C-72)
at least one of the following local start
authorization options: C-70, C-71, C-72
Store Authorization Data in the Authorization
Cache
TC_C_32 Persistent over reboot C If the Charging Station has an authorization C-49 and (((C-30 and C- Authorization Cache
cache AND the Charging Station supports at 70) or (C-31 and C-71)
least one of the following local start or (C-32 and C-72)) or
authorization options: C-30, C-31, C-32 OR (C-36 or C-37))
supports at least one of the following remote
start authorization options: C-36, C-37
TC_C_33 Update on AuthorizeResponse C If the Charging Station has an authorization C-49 and (((C-30 and C- Authorization Cache
cache AND the Charging Station supports at 70) or (C-31 and C-71)
least one of the following local start or (C-32 and C-72)) or
authorization options: C-30, C-31, C-32 OR (C-36 or C-37))
supports at least one of the following remote
start authorization options: C-36, C-37
TC_C_34 Update on TransactionResponse C If the Charging Station has an authorization C-49 and (((C-30 and C- Authorization Cache
cache AND the Charging Station supports at 70) or (C-31 and C-71)
least one of the following local start or (C-32 and C-72)) or
authorization options: C-30, C-31, C-32 OR (C-36 or C-37))
supports at least one of the following remote
start authorization options: C-36, C-37
OCPP 2.0.1 Edition 4 - © Open Charge Alliance 2025 18/52 Part 5 - Certification Profiles


## Page 21

Edition 4, 2025-12-03
Related features
TC_C_36 AuthCacheCtrlr.LocalPreAuthorize = false C If the Charging Station has an authorization C-49 and (((C-30 and C- Authorization Cache
cache AND the Charging Station supports at 70) or (C-31 and C-71)
least one of the following local start or (C-32 and C-72)) or
authorization options: C-30, C-31, C-32 OR (C-36 or C-37))
supports at least one of the following remote
start authorization options: C-36, C-37
TC_C_46 AuthCacheLifeTime C If the Charging Station has an authorization C-49 and C-53 and (((C- Authorization Cache &
cache AND supports to set a lifetime for its 30 and C-70) or (C-31 AuthCacheLifeTime
entries AND the Charging Station supports at and C-71) or (C-32 and
least one of the following local start C-72)) or (C-36 or C-
authorization options: C-30, C-31, C-32 OR 37))
supports at least one of the following remote
start authorization options: C-36, C-37
Clear Authorization Data in Authorization
Cache
TC_C_37 Accepted C M If the Charging Station has an authorization C-49 and (((C-30 and C- Authorization Cache
cache AND the Charging Station supports at 70) or (C-31 and C-71)
least one of the following local start or (C-32 and C-72)) or
authorization options: C-30, C-31, C-32 OR (C-36 or C-37))
supports at least one of the following remote
start authorization options: C-36, C-37
TC_C_38 Rejected C M If the Charging Station has an authorization C-49 and (((C-30 and C- Authorization Cache
cache AND the Charging Station supports at 70) or (C-31 and C-71)
least one of the following local start or (C-32 and C-72)) or
authorization options: C-30, C-31, C-32 OR (C-36 or C-37))
supports at least one of the following remote
start authorization options: C-36, C-37
Authorization by GroupId
TC_C_41 Success with Authorization Cache C For CS: C-49 and ((C-30 and C- Authorization Cache
- The Charging Station supports at least one of 70) or (C-31 and C-71)
the following local start authorization options: or (C-32 and C-72))
C-30, C-31, C-32
- If the Charging Station has an authorization
cache.
TC_C_44 Invalid status with Authorization Cache C For CS: C-49 and ((C-30 and C- Authorization Cache
- The Charging Station supports at least one of 70) or (C-31 and C-71)
the following local start authorization options: or (C-32 and C-72))
C-30, C-31, C-32
- If the Charging Station has an authorization
cache.
Authorization through authorization cache
OCPP 2.0.1 Edition 4 - © Open Charge Alliance 2025 19/52 Part 5 - Certification Profiles


## Page 22

Edition 4, 2025-12-03
Related features
TC_C_08 Accepted C M If the Charging Station has an authorization C-49 and (((C-30 and C- Authorization Cache
cache AND the Charging Station supports at 70) or (C-31 and C-71)
least one of the following local start or (C-32 and C-72)) or
authorization options: C-30, C-31, C-32 OR (C-36 or C-37))
supports at least one of the following remote
start authorization options: C-36, C-37
TC_C_09 Invalid & Not Accepted C If the Charging Station has an authorization C-49 and (((C-30 and C- Authorization Cache
cache AND the Charging Station supports at 70) or (C-31 and C-71)
least one of the following local start or (C-32 and C-72)) or
authorization options: C-30, C-31, C-32 OR (C-36 or C-37))
supports at least one of the following remote
start authorization options: C-36, C-37
TC_C_12 Invalid & Accepted C If the Charging Station has an authorization C-49 and (((C-30 and C- Authorization Cache
cache AND the Charging Station supports at 70) or (C-31 and C-71)
least one of the following local start or (C-32 and C-72)) or
authorization options: C-30, C-31, C-32 OR (C-36 or C-37))
supports at least one of the following remote
start authorization options: C-36, C-37
TC_C_10 Blocked C If the Charging Station has an authorization C-49 and (((C-30 and C- Authorization Cache
cache AND the Charging Station supports at 70) or (C-31 and C-71)
least one of the following local start or (C-32 and C-72)) or
authorization options: C-30, C-31, C-32 OR (C-36 or C-37))
supports at least one of the following remote
start authorization options: C-36, C-37
TC_C_11 Expired C If the Charging Station has an authorization C-49 and (((C-30 and C- Authorization Cache
cache AND the Charging Station supports at 70) or (C-31 and C-71)
least one of the following local start or (C-32 and C-72)) or
authorization options: C-30, C-31, C-32 OR (C-36 or C-37))
supports at least one of the following remote
start authorization options: C-36, C-37
TC_C_13 Accepted but cable not connected yet. C If the Charging Station has an authorization C-49 and (((C-30 and C- Authorization Cache
cache AND the Charging Station supports at 70) or (C-31 and C-71)
least one of the following local start or (C-32 and C-72)) or
authorization options: C-30, C-31, C-32 OR (C-36 or C-37))
supports at least one of the following remote
start authorization options: C-36, C-37
TC_C_15 StopTxOnInvalidId = false, C If the Charging Station has an authorization C-49 and C-03 and ((C- Authorization Cache &
MaxEnergyOnInvalidId > 0 cache AND the Charging Station supports at 30 and C-70) or (C-31 MaxEnergyOnInvalidId
least one of the following local start and C-71) or (C-32 and
authorization options: C-30, C-31, C-32 C-72))
If MaxEnergyOnInvalidId is implemented.
OCPP 2.0.1 Edition 4 - © Open Charge Alliance 2025 20/52 Part 5 - Certification Profiles


## Page 23

Edition 4, 2025-12-03
Related features
TC_C_16 StopTxOnInvalidId = true C If the Charging Station has an authorization C-49 and ((C-30 and C- Authorization Cache
cache AND the Charging Station supports at 70) or (C-31 and C-71)
least one of the following local start or (C-32 and C-72))
authorization options: C-30, C-31, C-32
TC_C_17 StopTxOnInvalidId = false C If the Charging Station has an authorization C-49 and ((C-30 and C- Authorization Cache
cache AND the Charging Station supports at 70) or (C-31 and C-71)
least one of the following local start or (C-32 and C-72))
authorization options: C-30, C-31, C-32
TC_C_18 StopTxOnInvalidId = true, C If the Charging Station has an authorization C-49 and C-03 and ((C- Authorization Cache &
MaxEnergyOnInvalidId > 0 cache AND the Charging Station supports at 30 and C-70) or (C-31 MaxEnergyOnInvalidId
least one of the following local start and C-71) or (C-32 and
authorization options: C-30, C-31, C-32 C-72))
If MaxEnergyOnInvalidId is implemented.
TC_C_20 Invalid M
TC_C_57 AuthCacheDisablePostAuthorize C If the Charging Station supports the option for C-59 and C-49 and (((C-
disabling remote authorization for cached 30 and C-70) or (C-31
invalid idTokens AND has an authorization and C-71) or (C-32 and
cache AND the Charging Station supports at C-72)) or (C-36 or C-
least one of the following local start 37))
authorization options: C-30, C-31, C-32, C-34 OR
supports at least one of the following remote
start authorization options: C-36, C-37
Local start transaction - Cable plugin first
TC_E_03 Success C M Applicable if one or more of the local start NOT AQ-2 and (C-30 or Authorization options for local start
authorization options is implemented. C-31 or C-32 or C-33 or
C-34 or C-35 or ISO
15118 support)
Local start transaction - Authorization first
TC_E_04 Success C M Applicable if one or more of the local start C-30 or C-31 or C-32 or Authorization options for local start
authorization options is implemented. C-33 or C-35
TC_E_05 Cable plugin timeout C Applicable if one or more of the local start C-30 or C-31 or C-32 or Authorization options for local start
authorization options is implemented. C-33 or C-35
TC_E_52 DisableRemoteAuthorization C If the Charging Station supports the option for C-58 and (C-30 or C-31 Local Authorization - using RFID
disabling remote authorization and or C-32) and (C-49 or ISO14443 / RFID ISO15693 /
The Charging Station supports at least one of Local Authorization KeyCode & Authorization Cache &
the following local start authorization options List Management) Local Authorization List.
C-30, C-31, C-32 and
Either Authorization Cache or Local
Authorization List is supported.
Start transaction options
OCPP 2.0.1 Edition 4 - © Open Charge Alliance 2025 21/52 Part 5 - Certification Profiles


## Page 24

Edition 4, 2025-12-03
Related features
TC_E_09 EVConnected C M TxStartPoint can either be ReadOnly with a (C-09.1 and (C-51 or
subset of the values or have a valueList of NOT C-09.6)) and NOT
supported values, that contains a subset. This AQ-2
testcase is applicable if the value EVConnected
is a supported value. And it should be possible
to not set ParkingBayOccupancy.
TC_E_10 Authorized - Local C M TxStartPoint can either be ReadOnly with a C-09.2 and (C-30 or C- Supported Transaction Start Points
subset of the values or have a valueList of 31 or C-32 or C-33 or C- & Authorization options for local
supported values, that contains a subset. This 34 or C-35 or ISO start & Authorization - eMAID
testcase is applicable if the value Authorized is 15118 support)
a supported value.
- If one or more of the local start authorization
options is implemented.
TC_E_13 Authorized - Remote C TxStartPoint can either be ReadOnly with a C-09.2 Supported Transaction Start points
subset of the values or have a valueList of
supported values, that contains a subset. This
testcase is applicable if the value Authorized is
a supported value.
TC_E_11 DataSigned C M CS: TxStartPoint can either be ReadOnly with a C-09.3 and (C-51 or Supported Transaction Start points
subset of the values or have a valueList of NOT (C-09.1 or C-09.2
supported values, that contains a subset. This or C-09.6))
testcase is applicable if the value DataSigned is
a supported value. And it should be possible to
not set ParkingBayOccupancy and
EVConnected and Authorized.
CSMS: Must at least be able to receive a signed
MeterValue. It does not need to be able to read
it.
TC_E_01 PowerPathClosed C M TxStartPoint can either be ReadOnly with a C-09.4 and (C-51 or Supported Transaction Start points
subset of the values or have a valueList of NOT (C-09.1 or C-09.2
supported values, that contains a subset. This or C-09.3 or C-09.6))
testcase is applicable if the value
PowerPathClosed is a supported value. And it
should be possible to not set
ParkingBayOccupancy and EVConnected and
Authorized and DataSigned.
OCPP 2.0.1 Edition 4 - © Open Charge Alliance 2025 22/52 Part 5 - Certification Profiles


## Page 25

Edition 4, 2025-12-03
Related features
TC_E_02 EnergyTransfer C M TxStartPoint can either be ReadOnly with a C-09.5 and (C-51 or Supported Transaction Start points
subset of the values or have a valueList of NOT (C-09.1 or C-09.2
supported values, that contains a subset. This or C-09.3 or C-09.4 or
testcase is applicable if the value C-09.6))
EnergyTransfer is a supported value. And it
should be possible to not set
ParkingBayOccupancy and EVConnected and
Authorized and DataSigned and
PowerPathClosed
TC_E_12 ParkingBayOccupied C M TxStartPoint can either be ReadOnly with a C-09.6 Supported Transaction Start points
subset of the values or have a valueList of
supported values, that contains a subset. This
testcase is applicable if the value
ParkingBayOccupied is a supported value.
Stop transaction options
TC_E_14 EVDisconnected - Charging Station side C M TxStopPoint can either be ReadOnly with a HFS-1 and C-10.1 and Supported Transaction Stop points
subset of the values or have a valueList of (C-52 or NOT (C-10.2
supported values, that contains a subset. This or C-10.3 or C-10.4))
testcase is applicable if the value EVConnected
is a supported value. And it should be possible
to not set EnergyTransfer and
PowerPathClosed and Authorized.
Charging Station does NOT have a fixed cable.
TC_E_20 EVDisconnected - EV side (able to charge IEC C M TxStopPoint can either be ReadOnly with a (C-10.1 AND (NOT Supported Transaction Stop points
61851-1 EV) subset of the values or have a valueList of (NOT C-52 AND (C-10.3
supported values, that contains a subset. This or C-10.4))) AND NOT
testcase is applicable if the value EVConnected (NOT C-06.1 AND NOT
is a supported value. And it should be possible C-52 AND C-10.2))
to not set EnergyTransfer and AND (AQ-9 OR Product
PowerPathClosed AND Subtype "Mode 1/2-
The Charging Station does NOT have following only Charging Station")
configuration combination; AND NOT Product
StopTxOnEVSideDisconnect mutability Subtype "Wireless
ReadOnly with value true AND TxStopPoint Charging Station"
mutability is ReadOnly and contains Authorized
OCPP 2.0.1 Edition 4 - © Open Charge Alliance 2025 23/52 Part 5 - Certification Profiles


## Page 26

Edition 4, 2025-12-03
Related features
TC_E_54 EVDisconnected - EV side (not able to charge C TxStopPoint can either be ReadOnly with a C-10.1 AND (NOT (NOT Supported Transaction Stop points
IEC 61851-1 EV) subset of the values or have a valueList of C-52 AND (C-10.2 or C-
supported values, that contains a subset. This 10.3 or C-10.4))) AND
testcase is applicable if the value EVConnected (HFS-4 OR ISO 15118
is a supported value. And it should be possible support OR Product
to not set EnergyTransfer and Subtype "Wireless
PowerPathClosed AND Charging Station") AND
The Charging Station does NOT have following NOT Product Subtype
configuration combination; "Mode 1/2-only
StopTxOnEVSideDisconnect mutability Charging Station"
ReadOnly with value true AND TxStopPoint
mutability is ReadOnly and contains Authorized
TC_E_15 StopAuthorized - Local C M TxStopPoint can either be ReadOnly with a C-10.2 and (C-70 or C- Supported Transaction Stop Points
subset of the values or have a valueList of 71 or C-72 or C-75) & Local Authorization - using RFID
supported values, that contains a subset. This ISO14443 / RFID ISO15693 /
testcase is applicable if the value Authorized is KeyCode / NoAuthorization
a supported value.
The Charging Station supports E07 Transaction
locally stopped by IdToken with at least one of
the following local stop authorization options:
C-70, C-71, C-72, C75
TC_E_21 StopAuthorized - Remote C M TxStopPoint can either be ReadOnly with a C-10.2 Supported Transaction Stop points
subset of the values or have a valueList of
supported values, that contains a subset. This
testcase is applicable if the value Authorized is
a supported value.
TC_E_16 Deauthorized - Invalid idToken C M TxStopPoint can either be ReadOnly with a (C-10.2 or C-10.3) and Supported Transaction Stop Points
subset of the values or have a valueList of C-01 and NOT C-35 & Local Authorization options for
supported values, that contains a subset. This local start
testcase is applicable if the value Authorized or
PowerPathClosed is a supported value.
Charging Station: If one or more of the local
start authorization options is implemented.
AND either a cache, local authorization list or
UnknownIdtag (C15) is implemented.
TC_E_17 Deauthorized - EV side disconnect C M This testcase is applicable if the value C-10.2 and C-06.2 and Supported Transaction Stop points
Authorized is a supported value for AQ-9 and NOT (NOT C-
TxStopPoint AND 52 AND (C-10.1 OR C-
EVConnected, PowerPathClosed and 10.3 OR C-10.4))
EnergyTransfer must not be set as TxStopPoint
AND
StopTxOnEVSideDisconnect true must be a
supported value.
OCPP 2.0.1 Edition 4 - © Open Charge Alliance 2025 24/52 Part 5 - Certification Profiles


## Page 27

Edition 4, 2025-12-03
Related features
TC_E_39 Deauthorized - timeout M M
TC_E_07 PowerPathClosed - Local stop C M TxStopPoint can either be ReadOnly with a C-10.3 and (C-52 or Supported Transaction Stop Points
subset of the values or have a valueList of NOT C-10.2) and (C-70 & Local Authorization - using RFID
supported values, that contains a subset. This or C-71 or C-72 or C- ISO14443 / RFID ISO15693 /
testcase is applicable if the value 75) KeyCode / NoAuthorization
PowerPathClosed is a supported value. And it
should be possible to not set Authorized.
The Charging Station supports E07 Transaction
locally stopped by IdToken with at least one of
the following local stop authorization options:
C-70, C-71, C-72, C75
TC_E_35 PowerPathClosed - Remote stop C TxStopPoint can either be ReadOnly with a C-10.3 and (C-52 or Supported Transaction Stop points
subset of the values or have a valueList of NOT C-10.2)
supported values, that contains a subset. This
testcase is applicable if the value
PowerPathClosed is a supported value. And it
should be possible to not set Authorized.
TC_E_37 PowerPathClosed - EV side disconnect C TxStopPoint can either be ReadOnly with a C-10.3 and (C-52 or Supported Transaction Stop points
subset of the values or have a valueList of NOT (C-10.1 or C-
supported values, that contains a subset. This 10.4)) AND (AQ-9 OR
testcase is applicable if the value Product Subtype
PowerPathClosed is a supported value. And it "Mode 1/2-only
should be possible to not set EnergyTransfer Charging Station" OR
and EVConnected. Product Subtype
"Wireless Charging
Station")
TC_E_08 EnergyTransfer stopped - StopAuthorized C M TxStopPoint can either be ReadOnly with a C-10.4 and (C-52 or Supported Transaction Stop points
subset of the values or have a valueList of NOT (C-10.2 or C-
supported values, that contains a subset. This 10.3))
testcase is applicable if the value
EnergyTransfer is a supported value. And it
should be possible to not set PowerPathClosed
and Authorized.
TC_E_22 EnergyTransfer stopped - SuspendedEV C M TxStopPoint can either be ReadOnly with a C-10.4 Supported Transaction Stop points
subset of the values or have a valueList of
supported values, that contains a subset. This
testcase is applicable if the value
EnergyTransfer is a supported value.
OCPP 2.0.1 Edition 4 - © Open Charge Alliance 2025 25/52 Part 5 - Certification Profiles


## Page 28

Edition 4, 2025-12-03
Related features
TC_E_19 ParkingBayUnoccupied C M TxStopPoint can either be ReadOnly with a C-10.5 and (C-52 or Supported Transaction Stop points
subset of the values or have a valueList of NOT (C-10.1 or C-10.2
supported values, that contains a subset. This or C-10.3 or C-10.4))
testcase is applicable if the value
ParkingBayOccupancy is a supported value.
And it should be possible to not set
EnergyTransfer and Authorized and
PowerPathClosed and EVConnected.
Disconnect cable on EV-side
TC_E_24 Deauthorize transaction - C The Charging Station does NOT have a HFS-1 and C-06.2 and Support for not maintaining
UnlockOnEVSideDisconnect is true permanently attached cable. C-12.1 and AQ-18 and authorization when cable
NOT (HFS-4 or (ISO disconnected on EV side & Support
UnlockOnEVSideDisconnect can be set to true
15118 support and for unlocking connector when
StopTxOnEVSideDisconnect can be set to true
NOT AQ-9 )) cable disconnected on EV side
TC_E_25 Deauthorize transaction - C UnlockOnEVSideDisconnect can be set to false C-06.2 and C-12.2 and Support for not maintaining
UnlockOnEVSideDisconnect is false StopTxOnEVSideDisconnect can be set to true AQ-18 and NOT (HFS-4 authorization when cable
or (ISO 15118 support disconnected on EV side & Support
and NOT AQ-9 )) for not unlocking connector when
cable disconnected on EV side
TC_E_26 Suspend transaction C M TxStopPoint can either be ReadOnly with a (C-10.2 or C-10.5) and
subset of the values or have a valueList of (C-52 or NOT (C-10.1
supported values, that contains a subset. This or C-10.3 or C-10.4))
testcase is applicable if the value and C-06.1 and C-12.2
ParkingBayOccupancy or Authorized is a and NOT (HFS-4 or
supported value. And it should be possible to (ISO 15118 support
not set EnergyTransfer and PowerPathClosed and NOT AQ-9 )) and
and EVConnected. NOT Product Subtype
"Mode 1/2-only
UnlockOnEVSideDisconnect can be set to false
Charging Station"
StopTxOnEVSideDisconnect can be set to false
TC_E_27 Suspend transaction - Fixed cable connection C TxStopPoint can either be ReadOnly with a (C-10.2 or C-10.5) and
timeout subset of the values or have a valueList of (C-52 or NOT (C-10.1
supported values, that contains a subset. This or C-10.3 or C-10.4))
testcase is applicable if the value and C-06.1 and C-12.2
ParkingBayOccupancy or Authorized is a and HFS-2 and NOT
supported value. And it should be possible to (HFS-4 or (ISO 15118
not set EnergyTransfer and PowerPathClosed support and NOT AQ-9
and EVConnected. )) and NOT Product
The Charging Station has a permanently Subtype "Mode 1/2-
only Charging Station"
attached cable at the Charging Station side.
UnlockOnEVSideDisconnect can be set to false
StopTxOnEVSideDisconnect can be set to false
OCPP 2.0.1 Edition 4 - © Open Charge Alliance 2025 26/52 Part 5 - Certification Profiles


## Page 29

Edition 4, 2025-12-03
Related features
Retry sending transaction message when
failed
TC_E_41 Max retry count reached M
TC_E_42 Success before reaching the max retry count M
TC_E_50 Max retry count reached - CallError M
TC_E_51 Success before reaching the max retry count - M
CallError
Offline Behaviour
TC_E_40 Connection loss during transaction M
TC_E_43 Transaction during offline period C Charging Station: If offline authorization is C-01 Offline transaction support
supported.
TC_E_44 Stop transaction during offline period C Charging Station: If one or more of the local C-70 or C-71 or C-72 or Local Authorization options for
stop authorization options is implemented. C-75 or ISO 15118 local start & Authorization - eMAID
support
TC_E_45 Stop transaction during offline period - Same C For CS: the Charging Station supports at least (C-70 or C-71 or C-72) Local Authorization - using RFID
GroupId one of the following local stop authorization AND (Local ISO14443 / RFID ISO15693 /
options: C-30, C-31, C-32 and Local Authorization List KeyCode and Local Authorization
Authorization List or Authorization Cache Management or C-49) List or Authorization Cache
Check Transaction status
TC_E_28 TransactionId unknown M
TC_E_29 Transaction with id ongoing - with message in M C C-16 Check TransactionStatus
queue
TC_E_30 Transaction with id ongoing - without message M C C-16 Check TransactionStatus
in queue
TC_E_31 Transaction with id ended - with message in C C Charging Station: CSMS: C-16 CSMS:
queue The following combination of conditions are CS: Check TransactionStatus
NOT true: NOT (
- No local authorization methods are supported NOT ((C-30 and C-70)
AND or (C-31 and C-71) or
- TxStopPoint mutability is ReadOnly and only (C-32 and C-72) or (C-
contains Authorized AND 35 and C-75)) AND
- TxCtrlr.StopTxOnEVSideDisconnect mutability (NOT C-10.1 AND NOT
is false and value is false C-10.3 AND NOT C-
10.4 AND NOT C-10.5)
AND
NOT C-06.2
)
OCPP 2.0.1 Edition 4 - © Open Charge Alliance 2025 27/52 Part 5 - Certification Profiles


## Page 30

Edition 4, 2025-12-03
Related features
TC_E_32 Transaction with id ended - without message in M
queue
TC_E_33 Without transactionId - with message in queue M C C-16 Check TransactionStatus
TC_E_34 Without transactionId - without message in M C C-16 Check TransactionStatus
queue
Reset Sequence Number
TC_E_53 CSMS accepting seqNo = 0 at start of M
transaction
Remote start transaction
TC_F_01 Cable plugin first C M If the Charging Station does not have a cable NOT AQ-2 and (C-36 or Authorization options for remote
lock. C-37 or C-38 or C-39) start
TC_F_02 Remote start first - AuthorizeRemoteStart is C M If AuthorizeRemoteStart can be set to true C-48.1 and (C-36 or C- Authorization options for remote
true 37 or C-38 or C-39) start
TC_F_03 Remote start first - AuthorizeRemoteStart is C M If AuthorizeRemoteStart can be set to false C-48.2 and (C-36 or C- Authorization options for remote
false 37 or C-38 or C-39) start
TC_F_04 Remote start first - Cable plugin timeout M M
Remote stop transaction
TC_F_08 Success M
TC_F_09 Rejected M
Remote unlock Connector
TC_F_05 With ongoing transaction C If the Charging Station has a detachable cable, HFS-1 and AQ-18
with a mechanized locking mechanism.
TC_F_06 Without ongoing transaction - Accepted C C If the Charging Station has a detachable cable, CSMS: C-11
with a mechanized locking mechanism. CS: HFS-1 and AQ-18
If the CSMS support the Unlocking connector
for Charging Station with detachable cable
(UnlockConnector) feature.
TC_F_07 Without ongoing transaction - No cable C If the Charging Station has a detachable cable, HFS-1 and AQ-18
connected with a mechanized locking mechanism.
TC_F_10 Without ongoing transaction - C If the Charging Station has a detachable cable, HFS-1 and AQ-18
UnknownConnector with a mechanized locking mechanism.
Trigger message
TC_F_11 MeterValues - Specific EVSE C C If the SUT supports TriggerMessage for C-29.1 TriggerMessage
requestedMessage MeterValues for a specific
EVSE.
TC_F_12 MeterValues - All EVSE C C If the SUT supports TriggerMessage for C-29.1 TriggerMessage
requestedMessage MeterValues for a all EVSE.
OCPP 2.0.1 Edition 4 - © Open Charge Alliance 2025 28/52 Part 5 - Certification Profiles


## Page 31

Edition 4, 2025-12-03
Related features
TC_F_13 TransactionEvent - Specific EVSE C C If the SUT supports TriggerMessage for C-29.2 TriggerMessage
requestedMessage TransactionEvent for a
specific EVSE.
TC_F_14 TransactionEvent - All EVSE C C If the SUT supports TriggerMessage for C-29.2 TriggerMessage
requestedMessage TransactionEvent for a all
EVSE.
TC_F_15 LogStatusNotification - Idle C C If the SUT supports TriggerMessage for C-29.3 TriggerMessage
requestedMessage LogStatusNotification.
TC_F_16 LogStatusNotification - Uploading C If the Charging Station supports C-29.3 TriggerMessage
TriggerMessage for requestedMessage
LogStatusNotification.
TC_F_17 FirmwareStatusNotification - Specific EVSE not C If the Charging Station supports C-29.4 TriggerMessage
relevant TriggerMessage for requestedMessage
FirmwareStatusNotification.
TC_F_18 FirmwareStatusNotification - Idle C C If the SUT supports TriggerMessage for C-29.4 TriggerMessage
requestedMessage
FirmwareStatusNotification.
TC_F_19 FirmwareStatusNotification - Downloading C If the Charging Station supports C-29.4 TriggerMessage
TriggerMessage for requestedMessage
FirmwareStatusNotification.
TC_F_20 Heartbeat M M
TC_F_23 StatusNotification - Specific EVSE - Available C C If the SUT supports TriggerMessage for C-29.5 TriggerMessage
requestedMessage StatusNotification for a
specific EVSE.
TC_F_24 StatusNotification - Specific EVSE - Occupied C C If the SUT supports TriggerMessage for C-29.5 TriggerMessage
requestedMessage StatusNotification for a
specific EVSE.
TC_F_26 BootNotification - Rejected C If the Charging Station supports C-29.6 TriggerMessage
TriggerMessage for requestedMessage
BootNotification.
TC_F_27 NotImplemented C M For CS: can only be done when NOT AQ-11
SignCombinedCertificate is notimplemented
Connector status Notification Charging Station: This can either be
implemented with the StatusNotification or
NotifyEvent message.
CSMS: Both StatusNotification and NotifyEvent
must be supported.
TC_G_01 Available to Occupied M
TC_G_02 Occupied to Available M
TC_G_20 Lock Failure M
OCPP 2.0.1 Edition 4 - © Open Charge Alliance 2025 29/52 Part 5 - Certification Profiles


## Page 32

Edition 4, 2025-12-03
Related features
Change Availability EVSE Charging Station: This can either be
implemented with the StatusNotification or
NotifyEvent message.
CSMS: Both StatusNotification and NotifyEvent
must be supported.
TC_G_03 Operative to inoperative M M
TC_G_09 Operative to operative M
TC_G_04 Inoperative to operative M M
TC_G_10 Inoperative to inoperative M
TC_G_11 With ongoing transaction M M
TC_G_18 state persists across reboot M
Change Availability Charging Station Charging Station: This can either be
implemented with the StatusNotification or
NotifyEvent message.
CSMS: Both StatusNotification and NotifyEvent
must be supported.
TC_G_05 Operative to inoperative M M
TC_G_12 Operative to operative M
TC_G_06 Inoperative to operative M M
TC_G_13 Inoperative to inoperative M
TC_G_21 state persists across reboot M
TC_G_14 With ongoing transaction M M
Change Availability Connector Charging Station: This can either be
implemented with the StatusNotification or
NotifyEvent message.
CSMS: Both StatusNotification and NotifyEvent
must be supported.
TC_G_07 Operative to inoperative M M
TC_G_15 Operative to operative M
TC_G_08 Inoperative to operative M M
TC_G_16 Inoperative to inoperative M
TC_G_17 With ongoing transaction M M
TC_G_19 state persists across reboot M
OCPP 2.0.1 Edition 4 - © Open Charge Alliance 2025 30/52 Part 5 - Certification Profiles


## Page 33

Edition 4, 2025-12-03
Related features
Clock-aligned Meter Values Charging Station can choose which
measurands are supported (At least one).
This can either be implemented with the
MeterValues or NotifyEvent message.
TC_J_01 No transaction ongoing M M C-40 Supported MeterValue Measurands
TC_J_02 Transaction ongoing M M C-40 Supported MeterValue Measurands
TC_J_03 EventType Ended M M C-40 Supported MeterValue Measurands
TC_J_04 Signed C M Charging Station: If signed MeterValues is C-42 Supported MeterValue Measurands
implemented & Signed Metervalues
CSMS: Must at least be able to receive a signed
MeterValue. It does not need to be able to read
it.
TC_J_06 No Meter Values during transaction C If AlignedDataSendDuringIdle is supported. C-28 AlignedDataSendDuringIdle
Sampled Meter Values Charging Station can choose which
measurands are supported (At least one).
TC_J_07 EventType Started - EVSE known M M C-40 Supported MeterValue Measurands
TC_J_08 Context Transaction.Begin - EVSE not known C M C-40 and NOT AQ-8 Supported MeterValue Measurands
AND (C-09.2 OR C- & possibility to enforce EVSE being
09.6) known.
TC_J_09 EventType Updated M M C-40 Supported MeterValue Measurands
TC_J_10 EventType Ended M M C-40 Supported MeterValue Measurands
TC_J_11 Signed C M Charging Station: If signed MeterValues is C-42 Supported MeterValue Measurands
implemented & Signed Metervalues
CSMS: Must at least be able to receive a signed
MeterValue. It does not need to be able to read
it.
Remote start transaction with charging profile
TC_K_38 Ignore chargingProfile C The Charging Station does NOT support Smart NOT Smart Charging
Charging.
Secure Firmware Update
TC_L_01 Installation successful M M
TC_L_02 InstallScheduled M C C-15 Scheduled firmware updates
TC_L_03 DownloadScheduled M C C-15 Scheduled firmware updates
TC_L_04 RevokedCertificate M
TC_L_05 InvalidCertificate M M
TC_L_06 InvalidSignature M M
TC_L_07 DownloadFailed M M
OCPP 2.0.1 Edition 4 - © Open Charge Alliance 2025 31/52 Part 5 - Certification Profiles


## Page 34

Edition 4, 2025-12-03
Related features
TC_L_08 InstallVerificationFailed or InstallationFailed M M
TC_L_09 InstallationFailed M
TC_L_10 AcceptedCanceled C M The Charging Station supports cancellling an C-60
ongoing firmware update
TC_L_11 Unable to cancel C M The Charging Station does NOT supports NOT C-60
cancellling an ongoing firmware update
TC_L_18 Missing firmware signing certificate and M
signature
TC_L_12 Unable to download/install firmware with C AllowNewSessionsPendingFirmwareUpdate is C-20 and NOT C-43 AllowNewSessionsPendingFirmwa
ongoing transaction - implemented. and NOT AQ-7 and reUpdate
AllowNewSessionsPendingFirmwareUpdate is The Charging Station is unable to download HFS-8 > 1
true AND install firmware while there is an ongoing
transaction.
TC_L_13 Unable to download/install firmware with C M AllowNewSessionsPendingFirmwareUpdate is NOT C-43 and NOT AQ-
ongoing transaction - implemented. 7
AllowNewSessionsPendingFirmwareUpdate is The Charging Station is unable to download
false AND install firmware while there is an ongoing
transaction.
TC_L_14 Unable to install and activate firmware with C AllowNewSessionsPendingFirmwareUpdate is C-20 and NOT C-43 AllowNewSessionsPendingFirmwa
ongoing transaction - implemented. and AQ-7 and HFS-8 > reUpdate
AllowNewSessionsPendingFirmwareUpdate is The Charging Station is unable to install 1
true firmware while there is an ongoing transaction
TC_L_15 Unable to install firmware with ongoing C AllowNewSessionsPendingFirmwareUpdate is NOT C-43 and AQ-7
transaction - implemented.
AllowNewSessionsPendingFirmwareUpdate is The Charging Station is unable to install
false firmware while there is an ongoing transaction
TC_L_16 Able to update firmware with ongoing C If the Charging Station supports Install C-43 Install Firmware with ongoing
transaction Firmware with ongoing transaction(s) transaction(s)
Retrieve certificates from Charging Station
TC_M_12 CSMSRootCertificate M
TC_M_13 ManufacturerRootCertificate M M
TC_M_17 CSMSRootCertificate & M
ManufacturerRootCertificate
TC_M_18 All certificateTypes M M
TC_M_19 No matching certificate found M M
Delete a certificate from a Charging Station
TC_M_20 Success M M
TC_M_21 Failed M
OCPP 2.0.1 Edition 4 - © Open Charge Alliance 2025 32/52 Part 5 - Certification Profiles


## Page 35

Edition 4, 2025-12-03
Related features
TC_M_22 No matching certificate found M
Install CA certificate
TC_M_01 CSMSRootCertificate M M
TC_M_02 ManufacturerRootCertificate M M
TC_M_05 Failed M
TC_M_07 Rejected - Certificate invalid M
TC_M_09 AdditionalRootCertificateCheck - Rejected C If the Charging Station supports AS-2 Additional Root Certificate check
AdditionalRootCertificateCheck with value true mechanism implemented
TC_M_30 AdditionalRootCertificateCheck - Reconnect C If the Charging Station supports AS-2 Additional Root Certificate check
using new CSMS Root - Success AdditionalRootCertificateCheck with value true mechanism implemented
TC_M_31 AdditionalRootCertificateCheck - Reconnect C If the Charging Station supports AS-2 Additional Root Certificate check
using new CSMS Root - Fallback mechanism AdditionalRootCertificateCheck with value true mechanism implemented
Retrieve Log Information
TC_N_25 Diagnostics Log - Success M M
TC_N_34 Rejected M
TC_N_26 Diagnostics Log - Upload failed M
TC_N_35 Security Log - Success M M
TC_N_36 Second Request C M If the Charging Station is able to cancel an C-57
ongoing log file upload.
Get Customer Information
TC_N_27 Accepted + data C M For CS: The Charging Station needs to support ((C-30 and C-70) or (C-
Local Authorization and either the Local 31 and C-71)) and
Authorization List or Authorization Cache. (Local Authorization
IdToken is used as customer information. List Management or C-
49)
TC_N_28 Accepted + no data C M For CS: The Charging Station needs to support ((C-30 and C-70) or (C-
Local Authorization and either the Local 31 and C-71)) and
Authorization List or Authorization Cache. (Local Authorization
IdToken is used as customer information. List Management or C-
49)
TC_N_29 Not Accepted M
Clear Customer Information
TC_N_30 Clear and report + data C M For CS: The Charging Station needs to support ((C-30 and C-70) or (C-
Local Authorization or the Authorization Cache. 31 and C-71)) and
IdToken is used as customer information. (Local Authorization
List Management or C-
49)
OCPP 2.0.1 Edition 4 - © Open Charge Alliance 2025 33/52 Part 5 - Certification Profiles


## Page 36

Edition 4, 2025-12-03
Related features
TC_N_31 Clear and report + no data C M For CS: The Charging Station needs to support ((C-30 and C-70) or (C-
Local Authorization or the Authorization Cache. 31 and C-71)) and
IdToken is used as customer information. (Local Authorization
List Management or C-
49)
TC_N_32 Clear and no report M M
TC_N_62 Clear and report - customerIdentifier C C Support for retrieving / deleting C-14
CustomerInformation - CustomerIdentifier
Data Transfer to the Charging Station
TC_P_01 Rejected / Unknown VendorId / Unknown M Charging Station must be able to Reject the
MessageId message.
Data Transfer to the CSMS
TC_P_02 Rejected / Unknown VendorId / Unknown M CSMS must be able to Reject the message.
MessageId
CustomData
TC_P_03 Receive custom data M M
Local Authorization List Management
Offline authorization through local
authorization list
TC_C_21 Accepted C The Charging Station must support at least one LA-0 and C-30 and C-
of the following local start authorization 70) or (C-31 and C-71)
options: C-30, C-31, C-32 or (C-32 and C-72
TC_C_22 Invalid C The Charging Station must support at least one LA-0 and (C-30 or C-31
of the following local start authorization or C-32)
options: C-30, C-31, C-32
TC_C_23 Blocked C The Charging Station must support at least one LA-0 and (C-30 or C-31
of the following local start authorization or C-32)
options: C-30, C-31, C-32
TC_C_24 Expired C The Charging Station must support at least one LA-0 and (C-30 or C-31
of the following local start authorization or C-32)
options: C-30, C-31, C-32
TC_C_25 Local Authorization List > Authorization Cache C The Charging Station must support at least one LA-0 and C-49 and (C-
of the following local start authorization 30 or C-31 or (C-32 and
options: C-30, C-31, C-32 C-72))
Online authorization through local
authorization list
TC_C_27 Accepted C LA-0
TC_C_28 Invalid & Not Accepted C LA-0
OCPP 2.0.1 Edition 4 - © Open Charge Alliance 2025 34/52 Part 5 - Certification Profiles


## Page 37

Edition 4, 2025-12-03
Related features
TC_C_31 Invalid & Accepted C LA-0
TC_C_29 Blocked C LA-0
TC_C_30 Expired C LA-0
TC_C_58 LocalAuthListDisablePostAuthorize C The Charging Station supports the option for LA-0 and LA-3
disabling remote authorization for invalid
idTokens stored at the Local Authorization List.
Authorization by GroupId
TC_C_40 Success with Local Authorization List C C For CS: CS: LA-0 and C-30 and
- The Charging Station supports at least one of C-70) or (C-31 and C-
the following local start authorization options: 71) or (C-32 and C-72
C-30, C-31, C-32 CSMS: LA-0
TC_C_43 Invalid status with Local Authorization List C C For CS: CS: LA-0 and C-30 and
- The Charging Station supports at least one of C-70) or (C-31 and C-
the following local start authorization options: 71) or (C-32 and C-72
C-30, C-31, C-32 CSMS: LA-0
Send Local Authorization List
TC_D_01 Full C C LA-0
TC_D_02 Differential Update C C LA-0
TC_D_03 Differential Remove C C LA-0
TC_D_04 Full with empy list C C LA-0
TC_D_05 Differential with empty list C LA-0
TC_D_06 VersionMismatch C LA-0
TC_D_07 Persistent over reboot C LA-0
Get Local List Version
TC_D_08 Success C C CS: LA-0 GetLocalListVersion
CSMS: LA-0 and LA-2
TC_D_09 No list available C LA-0
TC_D_10 Function disabled C LA-0
Clear Customer Information
TC_N_46 Update Local Authorization List C LA-0
Reservation
Reset Charging Station
TC_B_24 Reserved persists reset C R-0
Reserve a specific EVSE
TC_H_01 Accepted - Valid idToken C C R-0
OCPP 2.0.1 Edition 4 - © Open Charge Alliance 2025 35/52 Part 5 - Certification Profiles


## Page 38

Edition 4, 2025-12-03
Related features
TC_H_02 Accepted - Different idToken C R-0
TC_H_03 Occupied - EVSE Reserved C R-0
TC_H_04 Occupied - EVSE Occupied C R-0
TC_H_05 Faulted
TC_H_06 Unavailable C R-0
TC_H_07 Reservation Ended / not used C C R-0
TC_H_22 Configured to Reject C C For CS: The configuration variable CS: R-0 and R-3
ReservationCtrlr.ReservationEnabled is CSMS: R-0
implemented
TC_H_23 Replace reservation C R-0
TC_H_19 Use a reserved EVSE with GroupId C C R-0
Reserve an unspecified EVSE
TC_H_08 Accepted C C For CS: Depending on configuration variable R-0 and R-2 Support reservations of
ReservationNonSpecificEVSE unspecified EVSE
TC_H_09 Occupied - EVSE Reserved C Depending on configuration variable R-0 and R-2 Support reservations of
ReservationNonSpecificEVSE unspecified EVSE
TC_H_10 Occupied - EVSE Occupied C Depending on configuration variable R-0 and R-2 Support reservations of
ReservationNonSpecificEVSE unspecified EVSE
TC_H_12 Unavailable C Depending on configuration variable R-0 and R-2 Support reservations of
ReservationNonSpecificEVSE unspecified EVSE
TC_H_13 Rejected C Depending on the Charging Station not R-0 and NOT R-2 Support reservations of
supporting the configuration variable unspecified EVSE
ReservationNonSpecificEVSE
TC_H_14 Amount of EVSEs available equals the amount C C For CS: Depending on configuration variable R-0 and R-2 Support reservations of
of reservations ReservationNonSpecificEVSE unspecified EVSE
For CSMS: this wil be tested with > 1 EVSE
TC_H_24 GroupIdToken C For CS: Depending on configuration variable R-0 and R-2 Support reservations of
ReservationNonSpecificEVSE unspecified EVSE
Reserve a connector with a specific type
TC_H_15 Success C C R-0 and R-1 Support reservations of
connectorType
TC_H_16 Amount of available connectors of a type C R-0 and R-1 Support reservations of
equals the amount of reservations connectorType
Cancel reservation of an EVSE
TC_H_17 Success C C R-0
TC_H_18 Rejected C R-0
OCPP 2.0.1 Edition 4 - © Open Charge Alliance 2025 36/52 Part 5 - Certification Profiles


## Page 39

Edition 4, 2025-12-03
Related features
TC_H_20 Charging Station cancels reservation when C R-0
Faulted
TC_H_21 Charging Station cancels reservation when C R-0
Unavailable
Advanced Device Management
Get Custom Report
TC_B_16 with component criteria C DM-0
TC_B_17 with component/variable C DM-0
TC_B_18 with componentCriteria and C C DM-0
component/variables
TC_B_54 with component/variable, but no instance C DM-0
TC_B_55 with component/variable/instance C DM-0
TC_B_56 with component/variable, but no evseId C DM-0
Get Monitoring Report
TC_N_01 with monitoringCriteria C C DM-0
TC_N_02 with component/variable C C DM-0
TC_N_03 with component criteria and C C DM-0
component/variable
TC_N_47 Report all C C DM-0
TC_N_60 with component criteria and list of C DM-0
components/variables
Set Monitoring Base
TC_N_05 success C C DM-0
TC_N_06 test removal custom monitors C DM-0
Set Variable Monitoring
TC_N_08 One SetMonitoringData element C C DM-0
TC_N_09 Multiple elements on different component and C DM-0
variable
TC_N_10 Multiple monitors on the same component and C DM-0
variable
TC_N_11 Unknown component C DM-0
TC_N_12 Value out of range - Delta monitor C DM-0
TC_N_13 Value out of range - Threshold monitor C DM-0
TC_N_15 Duplicate Variable type/severity combination C DM-0
TC_N_24 Periodic event C C DM-0
OCPP 2.0.1 Edition 4 - © Open Charge Alliance 2025 37/52 Part 5 - Certification Profiles


## Page 40

Edition 4, 2025-12-03
Related features
TC_N_37 Unknown Variable C DM-0
TC_N_39 Component/Variable combination does NOT C DM-0
correspond
TC_N_40 Replace Variable Monitor C DM-0
TC_N_41 Return to FactoryDefault C DM-0
TC_N_43 First SetMonitoringData and third C DM-0
SetMonitoringData are valid, but the second
contains an out of range value
TC_N_51 Modifying a VariableMonitor and trigger C DM-0
TC_N_52 Removing a VariableMonitor C DM-0
Set Monitoring Level
TC_N_16 Success C C DM-0
TC_N_17 Out of range C C DM-0
Clear Monitoring
TC_N_18 Success C C DM-0
TC_N_19 Not found C DM-0
TC_N_44 Rejected C C CS: If the Charging Station has at least one CS: DM-0 and AQ-5
hardWired monitor. CSMS: DM-0
Alert Event
TC_N_20 Threshold value exceeded C DM-0
TC_N_21 HardWiredMonitor C C CS: If the Charging Station has at least one CS: DM-0 and AQ-5
hardWired monitor. CSMS: DM-0
TC_N_45 Delta value exceeded C DM-0
TC_N_48 Variable monitoring on write only C CS: if the CS supports Delta monitoring on the DM-0 and AQ-10
SecurityCtrlr.BasicAuthPassword
TC_N_49 LowerThreshold/UpperThreshold cleared after C DM-0
reboot
TC_N_50 Periodic Triggered C DM-0
TC_N_53 Persistant over reboot C DM-0
TC_N_56 Delta value NOT numeric exceeded C DM-0
Offline Notification
TC_N_22 OfflineMonitoringEventQueuingSeverity set C DM-0 and DM-3 OfflineMonitoringEventQueuingSev
equal or lower erity
TC_N_23 OfflineMonitoringEventQueuingSeverity set C DM-0 and DM-3 OfflineMonitoringEventQueuingSev
higher erity
OCPP 2.0.1 Edition 4 - © Open Charge Alliance 2025 38/52 Part 5 - Certification Profiles


## Page 41

Edition 4, 2025-12-03
Related features
Advanced User Interface
Show costs to EV Driver
TC_I_01 Show EV Driver running total cost during C C UI-0
charging
TC_I_02 Show EV Driver Final Total Cost After Charging C C UI-0
TC_I_07 Show EV Driver running total cost during C UI-0
charging - transactionEventResponse
Set Display Message
TC_O_01 Success C C UI-0 UI-1 and UI-2: Supported
MessagePriorities & Supported
MessageFormats
TC_O_26 Rejected C UI-0
TC_O_13 Display message at StartTime C C UI-0
TC_O_14 Remove message after EndTime C C UI-0
TC_O_17 NotSupportedPriority C C CS: In case it does not support 1 of the CS: UI-0 and NOT (UI-
MessagePriorities 1.1 and UI-1.2 and UI-
1.3)
CSMS: UI-0
TC_O_18 NotSupportedState C UI-0
TC_O_19 NotSupportedMessageFormat C C CS: In case it does not support 1 of the CS: UI-0 and NOT (UI-
MessageFormats 2.1 and UI-2.2 and UI-
2.3 and UI-2.4)
CSMS: UI-0
TC_O_20 Persistent over reboot C UI-0
TC_O_22 Multiple In front priority C If the Charging Station supports InFront priority UI-0 and UI-1.2 Supported MessagePriorities
InFront
TC_O_24 Second Alwaysfront priority C If the Charging Station supports AlwaysFront UI-0 and UI-1.1 Supported MessagePriorities
priority AlwaysFront
TC_O_36 State Charging C UI-0
TC_O_37 State Idle C UI-0
TC_O_38 State Unavailable C UI-0
TC_O_12 Replace DisplayMessage C C UI-0
Set Display Message - Specific transaction
TC_O_06 Success C C UI-0
TC_O_10 UnknownTransaction C C UI-0
TC_O_27 Display message at StartTime C C UI-0
OCPP 2.0.1 Edition 4 - © Open Charge Alliance 2025 39/52 Part 5 - Certification Profiles


## Page 42

Edition 4, 2025-12-03
Related features
TC_O_28 Remove message after EndTime C C UI-0
TC_O_30 Multiple In front priority C CS: If value "InFront" supported UI-0 and UI-1.2 Supported MessagePriorities
InFront
TC_O_32 Second Alwaysfront priority C CS: If value "AlwaysFront" supported UI-0 and UI-1.1 Supported MessagePriorities
AlwaysFront
Get all Display Messages
TC_O_02 Success C C UI-0
TC_O_03 No DisplayMessages configured C C UI-0
Get a Specific Display Message
TC_O_07 Id C C UI-0
TC_O_08 Priority C C UI-0 UI-1: Supported MessagePriorities
TC_O_09 State C C UI-0
TC_O_11 Unknown parameters C UI-0
TC_O_33 No DisplayMessages configured C UI-0
TC_O_34 Known Id, but not matching State C UI-0
TC_O_35 Known Id, but not matching Priority C Only if multiple messagePriorities supported UI-0 and ((UI-1.1 and Supported MessagePriorities
UI-1.2) or (UI-1.2 and
UI-1.3) or (UI-1.3 and
UI-1.1))
Clear Display Message
TC_O_04 Success C C UI-0
TC_O_05 Unknown Key C C UI-0
OCPP 2.0.1 Edition 4 - © Open Charge Alliance 2025 40/52 Part 5 - Certification Profiles


## Page 43

Edition 4, 2025-12-03
4.3. Test Cases Advanced Security
Related features
TC Id OCPP Compliance Testing Tool scenario Conf. Test Conf. test Condition / remark Feature Feature
for for CSMS no.
Charging
Station
TLS - Client-side certificate
TC_A_07 valid certificate M M
TC_A_08 Invalid certificate M
Update Charging Station Certificate by request of
CSMS
TC_A_11 Success - Charging Station Certificate M M
TC_A_14 Invalid certificate M M
TC_A_15 SignCertificateRequest Rejected M
TC_A_23 CertificateSignedRequest Timeout C If the Charging Station supports AS-3
CertificateSignedRequest Timeout
Upgrade Charging Station Security Profile
TC_A_21 No valid ChargingStationCertificate installed C If the last ChargingStationCertificate can be removed AQ-3
(Via other means than OCPP).
Delete a certificate from a Charging Station
TC_M_23 Unable to delete the Charging Station Certificate M
OCPP 2.0.1 Edition 4 - © Open Charge Alliance 2025 41/52 Part 5 - Certification Profiles


## Page 44

Edition 4, 2025-12-03
4.4. Test Cases Smart Charging
Related features
TC Id OCPP Compliance Testing Tool scenario Conf. Test Conf. test Condition / remark Feature Feature
for for CSMS no.
Charging
Station
Set Charging Profile
TC_K_01 TxDefaultProfile - Specific EVSE M M Remark: for CSMS TxDefaultProfile is mandatory,
specific values ValidFrom/ValidTo, Duration and limit
are tested.
TC_K_10 TxDefaultProfile - All EVSE M C SC-4 Support for TxDefaultProfile on
EVSEID #0
TC_K_60 TxProfile with ongoing transaction on the specified M M Remark for CSMS: combination TxProfile and Relative is
EVSE mandatory
TC_K_02 TxProfile without ongoing transaction on the specified M
EVSE
TC_K_11 Unable to set TxProfile on all EVSE at once M
TC_K_03 ChargingStationMaxProfile M M Remark: for CSMS ChargingStationMaxProfile is
mandatory, specific values ValidFrom/ValidTo, Duration
and limit are tested.
TC_K_19 ChargingProfileKind is Recurring M M Remark for CSMS: TxDefaultProfile or
ChargingStationMaxProfile. Configurable
recurrencyKind: weekly and Daily are mandatory
TC_K_12 ChargerRateUnit Rejected C If only 1 of the 2 ChargingRateUnits is supported by the NOT (SC-
Charging Station 2.1 and
SC-2.2)
TC_K_13 Persistent over reboot M
TC_K_14 Unexisting EVSEid M
TC_K_28 TxDefaultProfile with transaction ongoing M
TC_K_15 Not Supported M
TC_K_16 Unknown transactionId M
TC_K_21 ValidFrom M
TC_K_22 ValidTo M
TC_K_23 StartSchedule M
TC_K_70 Multiple Profiles M Remark for CSMS: at least two different stacklevels,
amount of ChargingProfiles: at least 2 different id’s
Replace charging profile
OCPP 2.0.1 Edition 4 - © Open Charge Alliance 2025 42/52 Part 5 - Certification Profiles


## Page 45

Edition 4, 2025-12-03
Related features
TC_K_04 With chargingProfileId M M
Remote start transaction with charging profile
TC_K_37 Success M M
Get Composite Schedule
TC_K_39 No ChargingProfile installed on Charging Station M
TC_K_40 Stacking ChargingProfiles M Remark for Charging Station: At least max stacklevel 1 SC-2 ChargingRateUnit
TC_K_41 Combining chargingProfilePurposes M Remark for Charging Station: amount of
ChargingProfiles at least 3
TC_K_42 chargingRateUnit not supported C If one of the ChargingRateUnits is not supported. NOT (SC-
2.1 and
SC-2.2)
TC_K_43 Specific EVSE M
TC_K_44 Charging Station M
TC_K_47 Unknown EVSEId M
Get Charging Profile
TC_K_29 EvseId 0 M M
TC_K_30 EvseId > 0 M M
TC_K_31 No EvseId M M
TC_K_32 chargingProfileId M M
TC_K_33 EvseId > 0 + stackLevel M M
TC_K_34 EvseId > 0 + chargingLimitSource M M
TC_K_35 EvseId > 0 + chargingProfilePurpose M M
TC_K_36 EvseId > 0 + chargingProfilePurpose + stackLevel M M
Clear Charging Profile
TC_K_05 With chargingProfileId M M
TC_K_06 With stackLevel/purpose combination for one profile M M
TC_K_07 With unknown stackLevel/purpose combination M
TC_K_08 Without previous charging profile M M
TC_K_09 Clearing a TxDefaultProfile - With ongoing transaction M
TC_K_24 With stackLevel/purpose combination for multiple C Applicable if the Charging Station has more than one HFS-8 > 1
profiles EVSE.
OCPP 2.0.1 Edition 4 - © Open Charge Alliance 2025 43/52 Part 5 - Certification Profiles


## Page 46

Edition 4, 2025-12-03
4.5. Test Cases ISO 15118 Support
Related features
TC Id OCPP Compliance Testing Tool scenario Conf. Test Conf. test Condition / remark Feature Feature
for for CSMS no.
Charging
Station
Update Charging Station Certificate by request of CSMS
TC_A_12 Success - V2G Certificate M M
Authorization using Contract Certificates 15118
TC_C_50 Online - Local contract certificate validation - Accepted M M
TC_C_51 Online - Local contract certificate validation - Rejected M M
TC_C_52 Online - Central contract certificate validation - Accepted C M Applicable if the Charging Station supports ISO-5
central contract validation.
TC_C_53 Online - Central contract validation fails C Applicable if the Charging Station supports ISO-5
central contract validation.
TC_C_54 Offline - ContractValidationOffline is true M
TC_C_55 Offline - ContractValidationOffline is false M
End of charging process 15118
TC_E_46 End of charging process 15118 M
Set Charging Profile
TC_K_01 TxDefaultProfile - Specific EVSE M M
TC_K_10 TxDefaultProfile - All EVSE M M
TC_K_60 TxProfile with ongoing transaction on the specified EVSE M M
TC_K_02 TxProfile without ongoing transaction on the specified M
EVSE
TC_K_11 Unable to set TxProfile on all EVSE at once M
TC_K_03 ChargingStationMaxProfile M M
TC_K_19 ChargingProfileKind is Recurring M M
TC_K_12 ChargerRateUnit Rejected C If only 1 of the 2 ChargingRateUnits is NOT (SC-
supported by the Charging Station 2.1 and
SC-2.2)
TC_K_13 Persistent over reboot M
TC_K_14 Unexisting EVSEid M
TC_K_28 TxDefaultProfile with transaction ongoing M
TC_K_16 Unknown transactionId M
OCPP 2.0.1 Edition 4 - © Open Charge Alliance 2025 44/52 Part 5 - Certification Profiles


## Page 47

Edition 4, 2025-12-03
Related features
TC_K_21 ValidFrom M
TC_K_22 ValidTo M
TC_K_23 StartSchedule M
Replace charging profile
TC_K_04 With chargingProfileId M M
Get Composite Schedule
TC_K_39 No ChargingProfile installed on Charging Station M
TC_K_40 Stacking ChargingProfiles M
TC_K_41 Combining chargingProfilePurposes M
TC_K_42 chargingRateUnit not supported C If one of the ChargingRateUnits is not NOT (SC-
supported. 2.1 and
SC-2.2)
TC_K_43 Specific EVSE M
TC_K_44 Charging Station M
TC_K_47 Unknown EVSEId M
Get Charging Profile
TC_K_29 EvseId 0 M M
TC_K_30 EvseId > 0 M M
TC_K_31 No EvseId M M
TC_K_32 chargingProfileId M M
TC_K_33 EvseId > 0 + stackLevel M M
TC_K_34 EvseId > 0 + chargingLimitSource M M
TC_K_35 EvseId > 0 + chargingProfilePurpose M M
TC_K_36 EvseId > 0 + chargingProfilePurpose + stackLevel M M
Clear Charging Profile
TC_K_05 With chargingProfileId M M
TC_K_06 With stackLevel/purpose combination for one profile M M
TC_K_24 With stackLevel/purpose combination for multiple profiles C Applicable if the Charging Station has more HFS-8 > 1
than one EVSE.
TC_K_07 With unknown stackLevel/purpose combination M
TC_K_08 Without previous charging profile M M
TC_K_09 Clearing a TxDefaultProfile - With ongoing transaction M
Charging with load leveling based on High Level
Communication
OCPP 2.0.1 Edition 4 - © Open Charge Alliance 2025 45/52 Part 5 - Certification Profiles


## Page 48

Edition 4, 2025-12-03
Related features
TC_K_53 Success M M
TC_K_54 No SASchedule (rejected) M
TC_K_55 EV charging profile exceeds limits M
TC_K_56 Offline M
Renegotiating a Charging Schedule
TC_K_57 Initiated by EV M M
TC_K_58 Initiated by CSMS M M
TC_K_59 Initiated by CSMS - Send NotifyEVChargingNeeds M
Certificate Installation EV
TC_M_26 Success M M
TC_M_27 Failed M
Certificate Update EV
TC_M_28 Success M M
TC_M_29 Failed M
Retrieve certificates from Charging Station
TC_M_14 V2GRootCertificate M M
TC_M_15 V2GCertificateChain M M
TC_M_16 MORootCertificate M M
Install CA certificate
TC_M_03 V2GRootCertificate M M
TC_M_04 MORootCertificate M M
Get Charging Station Certificate status
TC_M_24 Success M M
TC_M_25 Rejected M
Clear Customer Information
TC_N_63 Clear and report - customerCertificate C C If Support for retrieving / deleting ISO-4
CustomerInformation - CustomerCertificate is
supported.
OCPP 2.0.1 Edition 4 - © Open Charge Alliance 2025 46/52 Part 5 - Certification Profiles


## Page 49

Edition 4, 2025-12-03
Chapter 5. OCPP 2.0.1 Mandatory Controller components per
profile
Controller components contain variables that describe the supported features of a Charging Station and influence its behavior. In
OCPP 2.0.1 we have configuration variables that are required or optional, but these are contained by controller components.
Functionalities cannot be tested without the accompanying controller component, so for certification the following controller
components are mandatory:
Certification Profile / Feature Id Description
Core OCPPCommCtrlr
TxCtrlr
DeviceDataCtrlr
ClockCtrlr
SecurityCtrlr
SampledDataCtrlr
AlignedDataCtrlr
AuthCtrlr
Core: DM-0 MonitoringCtrlr
Core: LA-0 LocalAuthListCtrlr
Core: UI-0 TariffCostCtrlr
DisplayMessageCtrlr
Core: R-0 ReservationCtrlr
Advanced Security SecurityCtrlr (already part of Core)
Smart Charging SmartChargingCtrlr
ISO 15118 Support ISO15118Ctrlr
SmartChargingCtrlr
OCPP 2.0.1 Edition 4 - © Open Charge Alliance 2025 47/52 Part 5 - Certification Profiles


## Page 50

Edition 4, 2025-12-03
Chapter 6. Appendix A: additional questions for the Protocol
Implementation Conformance Statement
To perform the certification testing, the test lab need some additional information (for the test selection). This concerns the
following questions:
6.1. Questions for Charging Stations
Id Additional questions for lab testing
AQ-1 Can the last CSMSRootCertificate be removed?
AQ-2 Does the Charging Station have a cable lock, which prevents the EV driver to connect the EV and EVSE
before authorization?
AQ-3 Can the last ChargingStationCertificate be removed (via other means than OCPP)?
AQ-4 Is there at least one unsupported NumberOfPhases?
AQ-5 Does the Charging Station have at least one hardWired monitor? If yes, which hardWired monitor should
be used for the certification test
AQ-6 Does the Charging Station have a pre-configured monitor? If yes, which pre-configured monitor should
be used for the certification test
AQ-7 Is your Charging Station able to download firmware while there is an ongoing transaction?
AQ-8 Does your Charging Station enforce a selection of EVSE (by design) prior to authorization?
AQ-9 Does your Charging Station support charging an EV using IEC 61851-1 (Mode 3)?
AQ-10 Does your Charging Station support setting a Delta monitor on the WriteOnly component.variable
SecurityCtrlr.BasicAuthPassword?
AQ-11 Does your Charging Station support a combined charging station Certificate (for both OCPP and ISO
15118)
AQ-18 Does your Charging Station have at least one connector with an (automatic) mechanized locking
mechanism on Charging Station side? (this is always true for connectorTypes; sType2 and sType3)
6.2. Questions for CSMSs
Id Additional questions for lab testing
AQ-12 Is a FullInventory requested during onboarding / booting test cases?
AQ-13 Does your CSMS support Absolute values for the following Charging Profiles:
AQ-13.1 TxDefaultProfile
AQ-13.2 ChargingStationMaxProfile
AQ-14 Does your CSMS support Recurring values for the following Charging Profiles:
AQ-14.1 TxDefaultProfile
AQ-14.2 ChargingStationMaxProfile
AQ-16 Does the CSMS reject unknown Charging Stations during websocket connection setup?
AQ-17 Can your CSMS be configured to first respond to a BootNotificationRequest with status Pending or
Rejected?
OCPP 2.0.1 Edition 4 - © Open Charge Alliance 2025 48/52 Part 5 - Certification Profiles


## Page 51

Edition 4, 2025-12-03
Chapter 7. Appendix B: Hardware feature set
The table below gives an overview of the hardware feature set Ids that are used for determining whether test cases are needed /
applicable for certification.
Table 4. Hardware features
Id Hardware Feature
HFS-1 Charging Station has a detachable cable
HFS-2 Charging Station has a fixed cable
HFS-3 Charging Station has AC support
HFS-4 Charging Station has DC support
HFS-5 Charging Station has 1 phase support
HFS-6 Charging Station has 2 phase support
HFS-7 Charging Station has 3 phase support
HFS-8 No. EVSEs of Charging Station
HFS-9 Communication technology
HFS-10 RFID readers
HFS-11 DC power level (kW)
HFS-12 Number of displays
OCPP 2.0.1 Edition 4 - © Open Charge Alliance 2025 49/52 Part 5 - Certification Profiles


## Page 52

Edition 4, 2025-12-03
Chapter 8. Appendix C: Features vs. OCPP use cases
The table below gives an overview of the use cases / configuration variables that the features are applicable for / referring to in the
OCPP 2.0.1 Specificiation Part 2.
Table 5. Optional features vs. related use cases
Id Feature Related use cases
Core
C-01 Support for offline authorization of transactions C15, C10, C11, C12
C-02 Support for allowing Offline Authorization for Unknown Ids C15
(OfflineTxForUnknownIdEnabled)
C-03 Support for maximizing energy for invalid ids (MaxEnergyOnInvalidId) C15, E05
C-04 Support to limit StatusNotifications (MinimumStatusDuration) Configuration Variable for G01
C-06 Authorization status after cable disconnected on EV side
(StopTxOnEVSideDisconnect)
C-06.1 Support for maintaining authorization when cable disconnected on EV side E10
C-06.2 Support for not maintaining authorization when cable disconnected on EV side E09
C-07 Support for using a Master Pass for charging stations with UI (MasterPassGroupId) C16
C-08 Support for using a Master Pass for charging stations without UI (MasterPassGroupId) C16
C-09 Supported Transaction Start points (TxStartPoint) E01
C-09.1 Start transaction options - EVConnected E01-S2
C-09.2 Start transaction options - Authorized E01-S3
C-09.3 Start transaction options - DataSigned E01-S4
C-09.4 Start transaction options - PowerPathClosed E01-S5
C-09.5 Start transaction options - EnergyTransfer E01-S6
C-09.6 Start transaction options - ParkingBayOccupancy E01-S1
C-10 Supported Transaction Stop points (TxStopPoint) E06
C-10.1 Stop transaction options - EVConnected E06-S2
C-10.2 Stop transaction options - Authorized E06-S3
C-10.3 Stop transaction options - PowerPathClosed E06-S5
C-10.4 Stop transaction options - EnergyTransfer E06-S6
C-10.5 Stop transaction options - ParkingBayOccupancy E06-S1
C-12 Unlocking of connector when cable disconnected on EV side E09, E10
(UnlockOnEVSideDisconnect)
C-12.1 Support for unlocking connector when cable disconnected on EV side E09, E10
C-12.2 Support for not unlocking when cable disconnected on EV side E09, E10
C-13 Support for Reset per EVSE (AllowReset) B11, B12
C-14 Support for retrieving / deleting CustomerInformation - CustomerIdentifier N09, N10
C-20 Allowing New Sessions Pending a FirmwareUpdate Configuration Variable for L01
(AllowNewSessionsPendingFirmwareUpdate)
C-21 Support for queuing all or only Transaction related messages until they are delivered to Optional
the CSMS (QueueAllMessages)
Time related settings
C-23 Supported time sources (TimeSource)
C-25 Support for setting a TimeOffset (TimeOffset) Configuration Variable (B05,
B06)
C-26 Support for setting the TimeZone (TimeZone) Configuration Variable (B05,
B06)
C-28 Toggle sending clock aligned meter values when a transaction is ongoing / Idle Configuration Variable for J01
(AlignedDataSendDuringIdle)
C-29 TriggerMessage F06
C-29.1 Trigger message - MeterValues F06
C-29.2 Trigger message - TransactionEvent F06
OCPP 2.0.1 Edition 4 - © Open Charge Alliance 2025 50/52 Part 5 - Certification Profiles


## Page 53

Edition 4, 2025-12-03
Id Feature Related use cases
C-29.3 Trigger message - LogStatusNotification F06
C-29.4 Trigger message - FirmwareStatusNotification F06
C-29.5 Trigger message - StatusNotification F06
C-29.6 Trigger message - BootNotification F06
Authorization options for local start
C-30 Authorization - using RFID ISO14443 C01
C-31 Authorization - using RFID ISO15693 C01
C-32 Authorization - using KeyCode C04
C-33 Authorization - using locally generated id C06
C-34 Authorization - MacAddress C06
C-35 Authorization - NoAuthorization C02
Authorization options for remote start (mandatory to support at least one)
C-36 Authorization - using RFID ISO14443 C01
C-37 Authorization - using RFID ISO15693 C01
C-38 Authorization - using centrally, in the CSMS (or other server) generated id C05
C-39 Authorization - NoAuthorization C02
C-40 Supported MeterValue Measurands J01, J02
(SampledDataTx{Started,Updated,Ended}Measurands,
AlignedDataMeasurands)
C-41 Supported Cipher Suites See requirement A00.FR.318,
A00.FR.319, A00.FR.421,
A00.FR.422
C-42 Signed Metervalues (SampledDataSignReadings) J01, J02
C-43 Install and activate Firmware with ongoing transaction(s) Configuration Variable for L01
(AllowNewSessionsPendingFirmwareUpdate)
C-47 Support for falling back to default OCPP reconnection mechanism when B10 (FR.07)
NetworkConnection profile connection has failed
C-48 Authorization of remote start (AuthorizeRemoteStart) F01, F02
C-48.1 Option for authorization in case of a remote start F01, F02
C-48.2 Option for no authorization in case of a remote start F01, F02
C-58 Option for disabling remote authorization (DisableRemoteAuthorization) Configuration Variable (B05,
B06)
C-49 Authorization Cache (AuthCacheEnabled) C10, C11, C12
C-59 Option for disabling remote authorization for cached invalid idTokens Configuration Variable for C10,
(AuthCacheDisablePostAuthorize) C12
C-51 Configurable TxStartPoint Configuration Variable for E01
C-52 Configurable TxStopPoint Configuration Variable for E06
C-53 Support for lifetime cached token (AuthCacheLifeTime) Configuration Variable for C10
C-54 Supported policies for replacing cached entries (AuthCachePolicy) Configuration Variable for C10,
C11, C12
C-56 Support for providing the SummaryInventory B07
C-57 Support for cancelling ongoing log file upload N01 (AcceptedCanceled)
C-60 Support for cancelling ongoing firmware update L01, L02 (AcceptedCanceled)
C-61 Security Profile 1 - Unsecured Transport with Basic Authentication A01
Authorization options for local stop
C-70 Authorization - using RFID ISO14443 C01
C-71 Authorization - using RFID ISO15693 C01
C-72 Authorization - using KeyCode C04
C-75 Authorization - NoAuthorization C02
Reservation
R-0 Support for Reservation H01-H04
OCPP 2.0.1 Edition 4 - © Open Charge Alliance 2025 51/52 Part 5 - Certification Profiles


## Page 54

Edition 4, 2025-12-03
Id Feature Related use cases
R-1 Support for reservations of connectorType H01.S3
R-2 Support for reservations of unspecified EVSE (ReservationNonEvseSpecific) H01.S1
R-3 Support for disabling Reservations (ReservationEnabled) Configuration Variable for H01
Advanced Device Management
DM-0 Support for Advanced Device Management Optional
DM-3 Queue notifyEventRequest messages for specific severities Configuration Variable for N07
(OfflineMonitoringEventQueuingSeverity)
Local Authorization List Management
LA-0 Support for Local Authorization List Management D01-D02
LA-1 Authorization list support (LocalAuthListEnabled) Configuration Variable for C13
LA-2 Support for GetLocalListVersion D02
LA-3 Option for disabling remote authorization for invalid idTokens stored at the Local Configuration Variable for C14
Authorization List (LocalAuthListDisablePostAuthorize)
Advanced User Interface
UI-0 Support for Advanced User Interface N02-N15
UI-1 Supported message priorities (DisplayMessageSupportedPriorities) O01
UI-2 Supported message formats (DisplayMessageSupportedFormats) O01
Advanced Security
AS-2 Additional root certificate check mechanism implemented Configuration Variable for M05
(AdditionalRootCertificateCheck)
AS-3 Update Charging Station Certificate - CertificateSignedRequest Timeout Configuration Variable for A02,
(CertSigningWaitMinimum,CertSigningRepeatTimes) A03
Smart Charging
SC-2 Supported charging rate units (ChargingScheduleChargingRateUnit) K01
SC-4 Support for TxDefaultProfile on EVSEID #0 K01
ISO 15118 support
ISO-4 Support for retrieving / deleting CustomerInformation - CustomerCertificate N09/N10
ISO-5 Charging Station can provide a contract certificate that it cannot validate to the CSMS Configuration Variable for C07
OCPP 2.0.1 Edition 4 - © Open Charge Alliance 2025 52/52 Part 5 - Certification Profiles
