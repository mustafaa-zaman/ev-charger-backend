# OCPP-2.0.1_edition4_errata_2026-11

> Extracted text from `OCPP-2.0.1_edition4_errata_2026-11.pdf`; source has 48 pages. Page markers preserve source locations.


## Page 1

OCPP 2.0.1 Edition 4
Errata 2026-11


## Page 2

Table of Contents
Disclaimer. . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . 1
Scope. . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . 2
Terminology and Conventions . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . 3
0. Part 0. . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . 4
1. Part 1. . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . 5
2. Part 2. . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . 6
2.1. Page 12 - (2026-02) - Updated reference 17 and added new references . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . 6
2.2. Page 21 - (2026-02) - Inclusion of RFC 8441 for HTTP/2 . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . 6
2.3. Page 21 - (2026-02) - A00.FR.308 - Additional requirement references . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . 6
2.4. Page 23 - (2026-02) - A00.FR.403 - Additional requirement references . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . 7
2.5. Page 74 - (2026-04) - B12 - Reset with ongoing transaction allows wait for cable disconnection. . . . . . . . . . . . . . . . . . . . . . . . 7
2.6. Page 24 - (2026-02) - A00.FR.411 - Additional requirement references . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . 9
2.7. Page 34 - (2026-02) - A02.FR.02 - Requirement reference correction. . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . 9
2.8. Page 37 - (2026-02) - A03.FR.02 - Requirement reference correction. . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . 9
2.9. Page 35 - (2026-02) - A02.FR.19 conditions made more specific [1158] . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . 9
2.10. Page 37 - (2026-02) - A03.FR.02 Only applies in security profile 3 [1167] . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . 10
2.11. Page 36, 37, 39, 457 - (2026-11) - A03 - Configurable certificate renewal lead time [1407]. . . . . . . . . . . . . . . . . . . . . . . . . . . 10
2.11.1. CertRenewalLeadTime. . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . 10
2.11.2. Updated A03 use case description . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . 11
2.11.3. Updated A03 requirements. . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . 11
2.12. Page 93 - (2026-09) - C07 Figure 26 is not binding [1343] . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . 12
2.12.1. Updated sequence diagrams for Authorization using Contract Certificates . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . 12
2.13. Page 94, 95, 488 - (2026-11) - C07 - New requirements C07.FR.18-21 and new variable
ISO15118Ctrlr.CentralContractPostValidation [1173]. . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . 13
2.13.1. CentralContractPostValidation. . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . 13
2.13.2. Changed and new C07 requirements. . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . 14
2.14. Page 123 - (2026-06) - transactionInfo.stoppedReasons mentions OCPP 2.1 use cases [1247] . . . . . . . . . . . . . . . . . . . . . . 15
2.15. Page 224 - (2026-02) - I06.FR.03 - added note about privacy [715]. . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . 15
2.16. Page 178 - (2026-06) - New F01.FR.27 and F02.FR.28 for evseId in RequestStartTransactionRequest [1281]. . . . . . . . . . . 15
2.17. Page 252 - (2026-09) - K01 - added missing requirement to reject ExternalConstraints from CSMS [1327]. . . . . . . . . . . . . 16
2.18. Page 293 - (2026-04) - L01.FR.04 - removed ECSchnorr algorithm option and clarify the signature verification the
Charging Station must do. . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . 16
2.19. Page 281 - (2026-11) - K15 - CSMS requirements for multiple TxProfiles with multiple charging schedules [1392] . . . . . . 17
2.19.1. Page 281 - K15 - Charging with load leveling based on High Level Communication - Requirements . . . . . . . . . . . . . . 17
2.20. Page 412 - (2026-02) - Improved description of UnitOfMeasureType [670]. . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . 17
2.21. Page 460 - (2026-09) - New variable DisabledIdTokenTypes [1363]. . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . 18
2.21.1. DisabledIdTokenTypes. . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . 18
2.21.2. MacAddressInAdditionalInfo. . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . 18
2.21.3. Appendix: Add MacAddress to additionalInfo types . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . 19
2.22. Page 467 - (2026-09) - New configuration variable RemoteStartWithoutEvseId [1311] . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . 19
2.22.1. RemoteStartWithoutEvseId. . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . 19
2.23. Page 491 - (2026-09) - New variable ISO15118Ctrlr.DisableOCSPPrefetching [1362] . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . 19
2.23.1. ISO15118DisableOCSPPrefetching. . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . 19
2.23.2. Updated M06 requirements accordingly. . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . 20
2.24. Appendix 3.2 - (2026-06) - Added EnergyRequest to ConnectedEV [1318]. . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . 20
3. Part 3. . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . 23
4. Part 4. . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . 24
4.1. Page 10 - (2026-02) - Update handling of unknown message type [1163] . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . 24
4.2. Page 16 - (2026-02) - MessageTypeNotSupported is deprecated [1161]. . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . 24
4.3. Page 16 - (2026-02) - Section 4.4 Extension fallback mechanism removed [1163]. . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . 24
5. Part 5. . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . 25
5.1. Page 25 - (2026-06) - TC_E_39_CS - Only applicable for TxStopPoint Authorized. . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . 25
6. Part 6. . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . 26
6.1. General. . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . 26
6.2. Charging Station. . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . 27
6.2.1. Page 23 - (2026-02) - TC_A_20_CS - Added note that the testcase will end when the SetNetworkProfile is rejected. . 27


## Page 3

6.2.2. Page 57 - (2026-04) - TC_B_21_CS - Clarification of charging station reboot behaviour with ongoing transactions. . . 27
6.2.3. Page 63 - (2026-11) - TC_B_24_CS - Missing variable to enable reservations [1415] . . . . . . . . . . . . . . . . . . . . . . . . . . . . 28
6.2.4. Page 65 - (2026-04) - TC_B_41_CS - Clarification of charging station reboot behaviour with ongoing transactions. . . 29
6.2.5. Page 102 - (2026-02) - TC_C_14_CS - Clarifications and Additional tool validations. . . . . . . . . . . . . . . . . . . . . . . . . . . . . 30
6.2.6. Page 107 - (2026-02) - TC_C_17_CS - Corrected wrong triggerReason [1113]. . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . 31
6.2.7. Page 96 - 138 - (2026-04) - C Test cases - Updated configuration state. . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . 32
6.2.8. Page 102 - 143 - (2026-04) - TC_C_14_CS/TC_C_45_CS/TC_C_47_CS/TC_C_48_CS/TC_C_49_CS - Removed
configuration variable masterPassGroupId. . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . 32
6.2.9. Page 124 - (2026-02) - TC_C_38_CS - Removed memory state IdTokenCached [1164] . . . . . . . . . . . . . . . . . . . . . . . . . . 33
6.2.10. Page 150/151 - (2026-02) - TC_C_26_CS - Clarification of main test and tool validation steps. . . . . . . . . . . . . . . . . . . 33
6.2.11. Page 162 - (2026-09) - TC_C_127_CS - Test case removed . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . 34
6.2.12. Page 159 - (2026-02) - TC_C_55_CS - Explicit mention of offline transactions only . . . . . . . . . . . . . . . . . . . . . . . . . . . . 34
6.2.13. Page 222 - (2026-06) - TC_E_41_CS, TC_E_42_CS, TC_E_50_CS and TC_E_51_CS - retry mechanism applied to
TransactionEventRequest after suspending energy transfer on EV side. . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . 35
6.2.14. Page 265 - (2026-04) - TC_G_11_CS - Clarity provided regarding sending status notifications of connectors not in
use. . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . 36
6.2.15. Page 269 - (2026-04) - TC_G_14_CS - Clarity provided regarding sending status notifications of connectors not in
use. . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . 37
6.2.16. Page 274 - (2026-06) - TC_G_17_CS - Updated tool and post scenario validations. . . . . . . . . . . . . . . . . . . . . . . . . . . . . 38
6.2.17. Page 401 - (2026-02) - TC_L_07_CS - Path to non-existent firmware updated. . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . 39
6.2.18. Page 337 - 384 - (2026-06) - Renamed Configuration variable. . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . 39
6.2.19. Page 737 - (2026-02) - TC_N_52_CS - NotifyEvent steps added. . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . 40
6.2.20. Page 449 - (2026-02) - TC_M_24_CS - GetCertificateStatusRequest is not intended to be sent for the V2G leaf
certificate. . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . 40
6.2.21. Page 552 - (2026-02) - TC_O_24_CS - Additions to tool validations. . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . 41
6.2.22. Page 585 - (2026-02) - Reusable state Booted now accepts StatusNotification Unavailable [1162]. . . . . . . . . . . . . . . 41
6.3. CSMS. . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . 44
6.3.1. Page 668 - 670 - (2026-04) - TC_C_47_CSMS/TC_C_48_CSMS/TC_C_49_CSMS - Removed configuration variable
masterPassGroupId . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . 44
6.3.2. Page 672 - (2026-06) - TC_C_51_CSMS - Corrected OCSP response and removed post scenario validations. . . . . . . . 44
6.3.3. Page 842/843 - (2026-09) - TC_M_26_CSMS / TC_M_28_CSMS - Included iso15118SchemaVersion information . . . 45


## Page 4

Disclaimer
Copyright © 2010 – 2026 Open Charge Alliance. All rights reserved.
This document is made available under the *Creative Commons Attribution-NoDerivatives 4.0 International Public License*
(https://creativecommons.org/licenses/by-nd/4.0/legalcode).
Version History
Version Date Description
2026-11 2026-12-09 Includes errata for Part 2, 5 and 6 of OCPP 2.0.1 Edition 4.
2026-09 2026-10-07 Includes errata for Part 2, 4, 5 and 6 of OCPP 2.0.1 Edition 4.
2026-06 2026-07-13 Includes errata for Part 2, 4, 5 and 6 of OCPP 2.0.1 Edition 4.
2026-04 2026-05-06 Includes errata for Part 2, 4, 5 and 6 of OCPP 2.0.1 Edition 4.
2026-02 2026-03-11 Includes errata for Part 2, 4, 5 and 6 of OCPP 2.0.1 Edition 4.
2025-11 2025-12-03 Includes errata for Part 1, 2, 4, 5 and 6 of OCPP 2.0.1 Edition 3.
2025-09 2025-09-30 Includes errata for Part 1, 2, 4, 5 and 6 of OCPP 2.0.1 Edition 3.
2025-06 2025-07-08 Includes errata for Part 2, 5 and 6 of OCPP 2.0.1 Edition 3.
2025-04 2025-04-30 Includes errata for Part 2, 5 and 6 of OCPP 2.0.1 Edition 3.
2025-02 2025-03-06 Includes errata for Part 2, 5 and 6 of OCPP 2.0.1 Edition 3.
2025-01 2025-01-23 Includes errata for Part 1-4 of OCPP 2.0.1 Edition 3
2024-11 2024-11-14 Includes errata for Part 5 and Part 6 of OCPP 2.0.1 Edition 3
2024-09 2024-09-25 Includes errata for Part 4, Part 5 and Part 6 of OCPP 2.0.1 Edition 3
2024-06 2024-06-27 Includes errata for Part 5 and Part 6.
OCPP 2.0.1 Edition 4 - © Open Charge Alliance 2026 1/45 Errata 2026-11


## Page 5

Scope
This document contains errata on the OCPP 2.0.1 documentation. These errata have to be read as an addition to the release of
OCPP 2.0.1 Edition 4.
The errata do not affect any schemas of OCPP messages. Certain errata do contain changes to requirements or even new
requirements, but only in cases where a requirement contains an obvious error and would not or could not be implemented literally.
New requirements are only added when they were already implicitly there. These changes have been discussed in or were proposed
by the Technology Working Group of the Open Charge Alliance.
The appendices of the OCPP specification can be updated without requiring a new OCPP release. This mainly concerns the
components and variables of the OCPP device model, which can be extended with new components or variables, as long as they
are optional.
OCPP 2.0.1 Edition 4 - © Open Charge Alliance 2026 2/45 Errata 2026-11


## Page 6

Terminology and Conventions
Bold: when needed to clarify differences, bold text might be used.
The errata entries are sorted by page number of the affected section of the specification document. When an errata entry affects
multiple parts of the specification, then the various changes are grouped together with subsections referring to the pages affected
by those changes.
This is version 2026-11 of the errata. The errata of this version are marked with "(2026-11)" in the section title.
In some cases the issue number by which it was reported, is added in square brackets at the end of the section title, e.g. "[349]". For
retrieval of the issue in the issue tracking system prefix the number with "OCPP20M", like "[OCPP20M-349]".
OCPP 2.0.1 Edition 4 - © Open Charge Alliance 2026 3/45 Errata 2026-11


## Page 7

0. Part 0
Currently no new errata for OCPP 2.0.1 Edition 4 part 0.
OCPP 2.0.1 Edition 4 - © Open Charge Alliance 2026 4/45 Errata 2026-11


## Page 8

Chapter 1. Part 1
Currently no new errata for OCPP 2.0.1 Edition 4 part 1.
OCPP 2.0.1 Edition 4 - © Open Charge Alliance 2026 5/45 Errata 2026-11


## Page 9

Chapter 2. Part 2
2.1. Page 12 - (2026-02) - Updated reference 17 and added new
references
Special Publication 800-57 updated with latest revision
Reference Description Note
Old [17] National Institute of Standards and Technology.
Special Publication 800-57 Part 1 Rev. 4,
Recommendation for Key Management. January
2016. https://csrc.nist.gov/publications/detail/sp/
800-57-part-1/rev-4/final
New [17] National Institute of Standards and Technology.
Special Publication 800-57 Part 1 Rev. 5,
Recommendation for Key Management. May 2020.
https://csrc.nist.gov/pubs/sp/800/57/pt1/r5/final
RFC 6818 defines certificate validation rules in A00.FR.308, A00.FR.403, and A00.FR.413.
Reference Description
[26] R F C 6 8 1 8. Updates to the Internet X.509 Public Key Infrastructure Certificate and Certificate Revocation List (CRL)
Profile. https://tools.ietf.org/html/rfc6818
[27] E u r o p ean Cybersecurity Certification Group Sub-group on Cryptography, Agreed Cryptographic Mechanisms, Version
2 .0, April 2025 https://certification.enisa.europa.eu/document/download/a845662b-aee0-484e-9191-
890c4cfa7aaa_en?filename=ECCG%20Agreed%20Cryptographic%20Mechanisms%20version%202.pdf
2.2. Page 21 - (2026-02) - Inclusion of RFC 8441 for HTTP/2
No. Type Description
1 Name TLS with Basic Authentication
…
7 Remark(s) TLS allows a number of configurations, not all of which provide sufficient security. The
requirements below describe the configurations allowed for OCPP.
The Charging Station should include the same header as used in Basic Auth RFC 2617, while
requesting to upgrade the http connection to a websocket connection as described in RFC 6455
a nd RFC 8441 (HTTP/2). The server first needs to validate the Authorization header before
upgrading the connection.
2.3. Page 21 - (2026-02) - A00.FR.308 - Additional requirement
references
ID Precondition Requirement definition Note
Old A00.FR.30 The Charging Station SHALL verify the
8 certification path of the CSMS’s certificate
according to the path validation rules
established in Section 6 of [3].
New A00.FR.30 The Charging Station SHALL verify the
8 certification path of the CSMS’s certificate
according to the path validation rules
established in Section 6 of [3] a nd Section 4 of
[26]
OCPP 2.0.1 Edition 4 - © Open Charge Alliance 2026 6/45 Errata 2026-11


## Page 10

2.4. Page 23 - (2026-02) - A00.FR.403 - Additional requirement
references
ID Precondition Requirement definition Note
Old A00.FR.40 The CSMS SHALL verify the certification path
3 of the Charging Station’s certificate according
to the path validation rules established in
Section 6 of [3]
New A00.FR.40 The CSMS SHALL verify the certification path
3 of the Charging Station’s certificate according
to the path validation rules established in
Section 6 of [3] a n d Section 4 of [26]
2.5. Page 74 - (2026-04) - B12 - Reset with ongoing transaction allows
wait for cable disconnection
New requirements have been added to clarify the expected behavior when a reset is requested during an ongoing transaction,
including the requirement to allow waiting for cable disconnection before performing the reset. Requirements were further updated
for clarity.
New requirement
ID Precondition Requirement definition Note
B12.FR.11 B12.FR.03 AND The Charging Station MAY wait for cable
The transaction(s) on the EVSE(s) are disconnection before initiating a reboot
terminated
B12.FR.12 B12.FR.07 AND The Charging Station MAY wait for cable
The transaction on the EVSE is disconnection before initiating a reset of the EVSE
terminated
B12.FR.13 B12.FR.11 The Charging Station SHALL reboot
B12.FR.14 B12.FR.12 The Charging Station SHALL reset the EVSE
Changed requirement
ID Precondition Requirement definition Note
Old B12.FR.01 When the Charging The Charging Station SHALL respond with a
Station receives a ResetResponse(Scheduled), to indicate
ResetRequest(OnIdle) whether the Charging Station will attempt to
AND a transaction is reset itself or EVSE after all transactions on
ongoing Charging Station or EVSE have ended.
New B12.FR.01 When the Charging The Charging Station SHALL respond with a
Station receives a ResetResponse(Scheduled)
ResetRequest(OnIdle)
AND a transaction is
ongoing
Old B12.FR.02 When the Charging The Charging Station SHALL respond with a
Station receives a ResetResponse(Accepted), to indicate whether
ResetRequest(Immedi the Charging Station will attempt to reset itself
ate) or EVSE.
AND a transaction is
ongoing
New B12.FR.02 When the Charging The Charging Station SHALL respond with a
Station receives a ResetResponse(Accepted)
ResetRequest(Immedi
ate)
AND a transaction is
ongoing
OCPP 2.0.1 Edition 4 - © Open Charge Alliance 2026 7/45 Errata 2026-11


## Page 11

ID Precondition Requirement definition Note
Old B12.FR.03 If no evseId is supplied The transaction of the Charging Station SHALL
be terminated normally, before the reboot, e.g.
AND
as in E06 - Stop Transaction.
If any transaction is in
progress and an
OnIdle reset is
received.
New B12.FR.03 B12.FR.01 AND The transaction of the Charging Station SHALL
If no evseId is supplied be terminated normally, before the reboot, e.g.
as in E06 - Stop Transaction.
Old B12.FR.04 If no evseId is supplied The Charging Station SHALL attempt to
terminate any transaction in progress and
AND
send a TransactionEventRequest (eventType =
If any transaction is in
Ended) message with triggerReason =
progress and an
ResetCommand and
Immediate Reset is
transactionInfo.stoppedReason =
received.
ImmediateReset for each terminated
transaction before performing a reboot.
New B12.FR.04 B12.FR.02 AND The Charging Station SHALL attempt to
terminate any transaction in progress and
If no evseId is supplied
send a TransactionEventRequest (eventType =
Ended) message with triggerReason =
ResetCommand and
transactionInfo.stoppedReason =
ImmediateReset for each terminated
transaction before performing a reboot.
Old B12.FR.05 If an Immediate Reset The Charging Station SHALL queue the
without evseId is TransactionEventRequest, reboot and resend
received and the the TransactionEventRequest after the reboot.
TransactionEventResp
onse is not received
within timeout.
New B12.FR.05 B12.FR.04 AND The Charging Station SHALL queue the
the TransactionEventRequest, reboot and resend
TransactionEventResp the TransactionEventRequest after the reboot.
onse is not received
within timeout.
Old B12.FR.07 If an evseId is supplied The transaction on the EVSE SHALL be
terminated normally, before the reset, e.g. as in
AND
E06 - Stop Transaction.
If a transaction is in
progress on the EVSE
and an OnIdle reset is
received.
New B12.FR.07 B12.FR.01 AND The transaction on the EVSE SHALL be
If an evseId is supplied terminated normally, before the reset, e.g. as in
E06 - Stop Transaction.
Old B12.FR.08 If an evseId is supplied The Charging Station SHALL attempt to
terminate the transaction in progress on the
AND
EVSE and send a TransactionEventRequest
If a transaction is in
(eventType = Ended) message with
progress on the EVSE
triggerReason = ResetCommand and
and an Immediate
transactionInfo.stoppedReason =
Reset is received.
ImmediateReset before resetting the EVSE.
New B12.FR.08 B12.FR.02 AND The Charging Station SHALL attempt to
terminate the transaction in progress on the
If an evseId is supplied
EVSE and send a TransactionEventRequest
(eventType = Ended) message with
triggerReason = ResetCommand and
transactionInfo.stoppedReason =
ImmediateReset before resetting the EVSE.
OCPP 2.0.1 Edition 4 - © Open Charge Alliance 2026 8/45 Errata 2026-11


## Page 12

2.6. Page 24 - (2026-02) - A00.FR.411 - Additional requirement
references
ID Precondition Requirement definition Note
Old A00.FR.41 The Charging Station SHALL verify the
1 certification path of the CSMS’s certificate
according to the path validation rules
established in Section 6 of [3]. (Same as
A00.FR.308)
New A00.FR.41 The Charging Station SHALL verify the
1 certification path of the CSMS’s certificate
according to the path validation rules
established in Section 6 of [3] a nd Section 4 of
[26]. (Same as A00.FR.308)
2.7. Page 34 - (2026-02) - A02.FR.02 - Requirement reference
correction
ID Precondition Requirement definition Note
Old A02.FR.02 The Charging Station SHALL generate a new
public / private key pair using one of the key
generation functions described in Section
4.2.1.3 of [16].
New A02.FR.02 The Charging Station SHALL generate a new
public / private key pair using one of the key
generation functions described in Section 8.1
of [27].
2.8. Page 37 - (2026-02) - A03.FR.02 - Requirement reference
correction
ID Precondition Requirement definition Note
Old A03.FR.02 The Charging Station SHALL generate a new
public / private key pair using one of the key
generation functions described in Section
4.2.1.3 of [16].
New A03.FR.02 The Charging Station SHALL generate a new
public / private key pair using one of the key
generation functions described in Section 8.1
of [27].
2.9. Page 35 - (2026-02) - A02.FR.19 conditions made more specific
[1158]
The condition "maximum number of increments reached" in A02.FR.19 has been made more explicit by referring to
CertSigningRepeatTimes configuration variable.
ID Precondition Requirement definition Note
Old A02.FR.19 A02.FR.18 AND The Charging Station SHALL stop resending
The maximum number the SignCertificateRequest, until it is requested
of increments is by the CSMS via a TriggerMessageRequest for
reached
SignChargingStationCertificate,
SignV2GCertificate or
SignCombinedCertificate.
OCPP 2.0.1 Edition 4 - © Open Charge Alliance 2026 9/45 Errata 2026-11


## Page 13

ID Precondition Requirement definition Note
New A02.FR.19 A02.FR.18 AND The Charging Station SHALL stop resending
CertSigningRepeatTim the SignCertificateRequest, until it is requested
es is reached by the CSMS via a TriggerMessageRequest for
SignChargingStationCertificate,
SignV2GCertificate or
SignCombinedCertificate.
2.10. Page 37 - (2026-02) - A03.FR.02 Only applies in security profile 3
[1167]
Creation of a new client certificate must only be done while operating with security profile 3, otherwise CSMS might refuse to sign a
client certificate.
Changed requirement
ID Precondition Requirement definition Note
Old A03.FR.02 When the Charging The Charging Station SHALL generate a new
Station detects that public / private key pair using one of the key
the current Charging generation functions described in Section
Station certificate will 4.2.1.3 of [16].
expire in one month.
New A03.FR.02 When the Charging The Charging Station SHALL generate a new
Station is connected public / private key pair using one of the key
w ith security profile 3 generation functions described in Section
AND 4.2.1.3 of [16].
detects that the
current Charging
Station certificate will
expire in one month.
2.11. Page 36, 37, 39, 457 - (2026-11) - A03 - Configurable certificate
renewal lead time [1407]
Use case A03 and requirement A03.FR.02 specify that the Charging Station initiates the renewal of a certificate when it will expire in
one month. This fixed period is not always appropriate, for example when the signing process of the Certificate Authority takes a
long time, or when the CSO wants to renew certificates well before they expire.
A new optional configuration variable SecurityCtrlr.CertRenewalLeadTime has been added to configure this period per
certificate type. The variable instance is a value of CertificateSigningUseEnumType. When the variable is not implemented for a
certificate type, the renewal lead time remains one month, as before. This keeps existing implementations backward compatible.
The variable has also been added to the list of variables of component SecurityCtrlr in Appendix 3 of the appendices document.
New configuration variable
2.11.1. CertRenewalLeadTime
Required no
Component componentNa SecurityCtrlr
me
Variable variableName CertRenewalLeadTime
variableInstanc <CertificateSigningUseEnumType>
e
variableAttribu mutability ReadWrite
tes
variableCharac unit s
teristics
dataType integer
OCPP 2.0.1 Edition 4 - © Open Charge Alliance 2026 10/45 Errata 2026-11


## Page 14

Description This configuration variable defines how many seconds before the expiry of a
certificate the Charging Station initiates the renewal of this certificate, as
described in use case A03 - Update Charging Station Certificate initiated by the
Charging Station.
The variable instance is the type of certificate to which the lead time applies,
which is one of the values of CertificateSigningUseEnumType:
ChargingStationCertificate or V2GCertificate.
When there is no instance for a certificate type, the Charging Station uses a
renewal lead time of one month (30 days = 2592000 seconds) for that certificate
type.
The value SHOULD be smaller than the validity period of the certificate.
Otherwise, the Charging Station will start the renewal immediately after a new
certificate has been installed.
Example: SecurityCtrlr.CertRenewalLeadTime["ChargingStationCertificate"] =
5184000 makes the Charging Station start the renewal of its Charging Station
certificate 60 days before it expires.
2.11.2. Updated A03 use case description
The description of use case A03 has been updated. A misplaced closing bracket in the description has also been corrected.
No. Type Description
1 Name Update Charging Station Certificate initiated by the Charging Station
…
4 Description The Charging Station detects that the certificate ChargingStationCertificate or
V2GCertificate for ISO 15118-2 ) it is using, will expire in one month w ithin the renewal lead
t i m e . T h e renewal lead time is one month, unless it is configured for the certificate type with
SecurityCtrlr.CertRenewalLeadTime. The Charging Station initiates the process to update its key
using SignCertificateRequest, indicating the requested certificate in the certificateType field.
…
2.11.3. Updated A03 requirements
Requirement A03.FR.02 no longer refers to a fixed period of one month, but to the renewal lead time. New requirements A03.FR.26
and A03.FR.27 define the renewal lead time.
Changed requirement
ID Precondition Requirement definition Note
Old A03.FR.02 When the Charging The Charging Station SHALL generate a new
Station is connected public / private key pair using one of the key
with security profile 3 generation functions described in Section 8.1
AND of [27].
detects that the
current Charging
Station certificate will
expire in one month.
New A03.FR.02 When the Charging The Charging Station SHALL generate a new
Station is connected public / private key pair using one of the key
with security profile 3 generation functions described in Section 8.1
AND of [27].
detects that the
current Charging
Station certificate will
expire in one month
w ithin the renewal lead
t ime (see A03.FR.26
and A03.FR.27).
New requirements
OCPP 2.0.1 Edition 4 - © Open Charge Alliance 2026 11/45 Errata 2026-11


## Page 15

ID Precondition Requirement definition Note
A03.FR.26 SecurityCtrlr.CertRenewalLeadTime is The Charging Station SHALL use the value of this The certificate type is a
implemented with an instance for the instance as the renewal lead time (in seconds) for value of
certificate type of the certificate the certificate. CertificateSigningUseEnu
mType.
A03.FR.27 SecurityCtrlr.CertRenewalLeadTime is The Charging Station SHALL use a renewal lead This is the behavior from
NOT implemented with an instance for time of one month (30 days) for the certificate. before
the certificate type of the certificate SecurityCtrlr.CertRenewa
lLeadTime was added.
This keeps existing
implementations
backward compatible.
2.12. Page 93 - (2026-09) - C07 Figure 26 is not binding [1343]
Use case C07 shows a sequence diagram for plug-and-charge with ISO 15118-2. This diagram is informational and not binding.
The remark of the use case has been updated to mention this. The sequence diagram has been updated with a recommended flow.
No. Type Description
1 Name Authorization using Contract Certificates
2 ID C07
… …
8 Remark(s) In edition 1 of 15118, the message timeout of the PaymentDetailsReq/Res message is 5 seconds.
In case certificate verification cannot be completed in that time it is possible to complete this
during the AuthorizationReq/Res, which can be extended up to 60 seconds.
When the Charging Station is offline, it is recommended to omit the payment option for ISO 15118
contract certificates from the ServiceDiscoveryRes and revert to External Identification Means
(use case C08), because certificate status cannot be checked.
F i g u r e 2 6 shows a sequence diagram of a PnC authorization. These figures are informational and
not binding.
2.12.1. Updated sequence diagrams for Authorization using Contract Certificates
OCPP 2.0.1 Edition 4 - © Open Charge Alliance 2026 12/45 Errata 2026-11


## Page 16

EV Charging Station CSMS (Sub)CA
ServiceDiscoveryReq()
ServiceDiscoveryRes(PaymentServiceList: Contract, ExternalPayment)
PaymentServiceSelectionReq(paymentOption: Contract)
PaymentServiceSelectionRes()
alt [Cached certificate checking]
PaymentDetailsReq(ContractCertificateChain, EMAID)
validate certificate chain
PaymentDetailsRes(GenChallenge)
AuthorizationReq(GenChallenge)
check signature of GenChallenge
AuthorizeRequest(idToken.EMAID, iso15118CertificateHashData[0..4])
check certificate against
cached OCSP response
check idToken validity
AuthorizeResponse(idTokenInfo, certificateStatus)
AuthorizationRes(EVSEProcessing, ResponseCode)
[Real-time certificate checking]
PaymentDetailsReq(ContractCertificateChain, EMAID)
validate certificate chain
PaymentDetailsRes(GenChallenge)
AuthorizationReq(GenChallenge)
check signature of GenChallenge
AuthorizeRequest(idToken.EMAID, iso15118CertificateHashData[0..4])
AuthorizationRes(EVSEProcessing = OnGoing)
OCSP request()
Some delay...
AuthorizationReq( ... )
OCSP response()
check certificate against
OCSP response
check idToken validity
AuthorizeResponse(idTokenInfo, certificateStatus)
AuthorizationRes(EVSEProcessing = Finished, ResponseCode)
Figure 26. Authorization using Contract Certificates with ISO 15118-2
2.13. Page 94, 95, 488 - (2026-11) - C07 - New requirements C07.FR.18-
21 and new variable ISO15118Ctrlr.CentralContractPostValidation
[1173]
Use case C07 did not describe when the Charging Station has to pass the contract certificate chain to the CSMS in the certificate
field of the AuthorizeRequest, and what to do when the Charging Station cannot validate the contract certificate chain and central
validation by the CSMS is not allowed. Requirements C07.FR.18 to C07.FR.21 have been added for this, the precondition of
C07.FR.01 has been changed so that it does not conflict with C07.FR.18, a note has been added to C07.FR.02, and a new variable
ISO15118Ctrlr.CentralContractPostValidation has been added that controls whether the contract certificate chain is also sent when
the Charging Station is able to validate it itself. The new variable has also been added to the list of variables of component
ISO15118Ctrlr in Appendix 3 of the appendices document.
New configuration variable
2.13.1. CentralContractPostValidation
Required no
Component componentNa ISO15118Ctrlr
me
OCPP 2.0.1 Edition 4 - © Open Charge Alliance 2026 13/45 Errata 2026-11


## Page 17

Variable variableName CentralContractPostValidation
variableAttribu mutability ReadWrite
tes
variableCharac dataType boolean
teristics
Description If this variable exists and has the value true, and
CentralContractValidationAllowed is true, then the Charging Station also includes
the contract certificate chain in the AuthorizeRequest when it is able to validate
the chain itself (C07.FR.20, C07.FR.21).
2.13.2. Changed and new C07 requirements
Changed requirements
ID Precondition Requirement definition Note
Old C07.FR.0 When Charging Station is online The Charging Station SHALL send an
1 AuthorizeRequest to the CSMS for
validation.
New C07.FR.0 When Charging Station is online The Charging Station SHALL send an
1 A ND NOT C07.FR.18 AuthorizeRequest to the CSMS for
validation.
Old C07.FR.0 C07.FR.01 The AuthorizeRequest SHALL contain the
2 eMAID and data needed for an OCSP
request with regards to the contract
certificate and certificate chain.
New C07.FR.0 C07.FR.01 The AuthorizeRequest SHALL contain the T he charging station sends
2 eMAID and data needed for an OCSP e i ther the certificate hash data
request with regards to the contract o r certificate chain (see
certificate and certificate chain. C07.FR.06, C07.FR.19,
C 0 7.FR.20) or both in the case
that
CentralContractPostVali
dation is true and the
c h arging station is able to
v alidate the contract certificate
c hain (see C07.FR.21).
New requirements
ID Precondition Requirement definition Note
C07.FR.18 When Charging Station is online The Charging Station SHALL NOT send an The charging station is not able to
AND AuthorizeRequest to the CSMS and Plug and validate the contract certificate
the Charging Station is not able to Charge SHALL NOT be initiated. chain and central validation is not
validate a contract certificate allowed, therefore the
chain, because it does not have prerequisites to initiate Plug and
the associated root certificate Charge have not been fulfilled.
AND
CentralContractValidation
Allowed is false or not
implemented
C07.FR.19 C07.FR.02 AND The AuthorizeRequest SHALL NOT contain the The charging station will only send
the Charging Station is able to contract certificate chain in the certificate the certificate hash data in the
validate a contract certificate attribute. iso15118CertificateHashData
attribute of the AuthorizeRequest.
chain AND
(CentralContractValidation
Allowed is false or not
implemented OR
CentralContractPostValida
tion is false or not implemented)
OCPP 2.0.1 Edition 4 - © Open Charge Alliance 2026 14/45 Errata 2026-11


## Page 18

ID Precondition Requirement definition Note
C07.FR.20 C07.FR.02 AND The AuthorizeRequest SHALL contain the
CentralContractValidation contract certificate chain in the certificate
attribute.
Allowed is true AND
CentralContractPostValida
tion is true
C07.FR.21 C07.FR.20 AND The AuthorizeRequest SHALL also contain the
the Charging Station is able to certificate hash data in the
validate a contract certificate iso15118CertificateHashData attribute.
chain
2.14. Page 123 - (2026-06) - transactionInfo.stoppedReasons mentions
OCPP 2.1 use cases [1247]
The last sentence of the following paragraph is referring to K18, K19 and Q01 which are OCPP 2.1 use cases that do not exist in
OCPP 2.0.1. The sentence has been removed.
transactionInfo.stoppedReason
(B12.FR.04, B12.FR.08) stoppedReason ImmediateReset is sent when transaction ended as result of a reset.
(C15.FR.04, C16.FR.08) stoppedReason DeAuthorized or MasterPass
(E03.FR.05, E05.FR.10, E06.FR.08/09, E07.FR.04/05/06, E15.FR.04, E17.FR.21/22, E18.FR.25) The stoppedReason must be
provided in the TransactionEventRequest(eventType=Ended), unless the value is Local, in which case it may be omitted.
(F02.FR.07, F03.FR.03, F04.FR.03) The above also applies to transactions that are stopped by a
RequestStopTransactionRequest, however in this case the stoppedReason value must be Remote.
(K18.FR.23, K19.FR.16, Q01.FR.05) stoppedReason ReqEnergyTransferRejected is sent when transaction is ended,
because requested energy transfer type is not granted.
2.15. Page 224 - (2026-02) - I06.FR.03 - added note about privacy [715]
A note has been added about protecting privacy when showing messages.
ID. Precondition Requirements
Old I06.FR.03 I06.FR.02 The Charging Station SHALL display the updated tariff
information to the EV Driver.
New I06.FR.03 I06.FR.02 The Charging Station SHALL display the updated tariff
information to the EV Driver.
N o t e: Charging Station should take measures to protect
t h e p rivacy of the EV Driver, for example by ensuring that
o n l y the authenticated user can view the message.
2.16. Page 178 - (2026-06) - New F01.FR.27 and F02.FR.28 for evseId in
RequestStartTransactionRequest [1281]
There has always been an implicit (silent) requirement that a CSMS is able to provide an EVSE ID in a
RequestStartTransactionRequest. It is only for flexibility that the option was given to let the charging station decide which EVSE to
use if it is able to do so. A charging station that cannot do this can reject the request. In that case CSMS will have to send a new
RequestStartTransaction with an EVSE ID.
Unfortunately, due to the evseId being an optional field, a CSMS could be implemented that is never sending an evseId and still
comply to the requirements. Therefore, a new requirement is added to close this gap.
New requirement
OCPP 2.0.1 Edition 4 - © Open Charge Alliance 2026 15/45 Errata 2026-11


## Page 19

ID Precondition Requirement definition Note
F01.FR.27 CSMS SHALL be able to provide an evseId in a F01.FR.07 allows a charging
RequestStartTransactionRequest for interoperability with station to reject a request
Charging Stations that do not accept without evseId. F01.FR.06
RequestStartTransactionRequest without it. allows CSMS to send a request
without evseId, but in case of
F01.FR.07 it must be able to
provide a evseId.
The same requirement is also for F02.
New requirement
ID Precondition Requirement definition Note
F02.FR.28 CSMS SHALL be able to provide an evseId in a (Same as F01.FR.27)
RequestStartTransactionRequest for interoperability with F02.FR.15 allows a charging
Charging Stations that do not accept station to reject a request
RequestStartTransactionRequest without it. without evseId. F02.FR.14
allows CSMS to send a request
without evseId, but in case of
F02.FR.15 it must be able to
provide a evseId.
2.17. Page 252 - (2026-09) - K01 - added missing requirement to reject
ExternalConstraints from CSMS [1327]
A CSMS is forbidden to send a ChargingStationExternalConstraints profile to a charging station, but a matching requirement that
Charging Station must reject it if it receives such a charging profile was missing.
New requirement
ID Precondition Requirement definition Note
K01.FR.62 When a Charging Station Charging Station SHALL respond with a status = Purpose not allowed from
receives a Rejected and optionally a statusInfo.reasonCode = CSMS.
SetChargingProfileRequest UnsupportedPurpose
from CSMS with
chargingProfilePurpose set
to
ChargingStationExter
nalConstraints
2.18. Page 293 - (2026-04) - L01.FR.04 - removed ECSchnorr algorithm
option and clarify the signature verification the Charging Station must
do
ID. Precondition Requirements Note
Old L01.FR.04 When the Charging Station has The signature SHALL be validated, by
successfully downloaded the calculating the signature over the entire
new firmware firmware file using the RSA-PSS or
ECSchnorr algorithm for signing, and the
SHA256 algorithm for calculating hash
values.
New L01.FR.04 When the Charging Station has T h e charging station SHALL verify the T he RSA-PSS or ECDSA
successfully downloaded the s ignature from the a l gorithm is used for signing.
new firmware U pdateFirmwareRequest with the hash P lease refer to section
o v er the entire received firmware file [certificate_properties] for more
c o mputed using the signature hash d etails about signature
algorithm. a lgorithms and computing hash
values.
OCPP 2.0.1 Edition 4 - © Open Charge Alliance 2026 16/45 Errata 2026-11


## Page 20

2.19. Page 281 - (2026-11) - K15 - CSMS requirements for multiple
TxProfiles with multiple charging schedules [1392]
Requirement K15.FR.22 describes how the Charging Station combines the charging schedules when CSMS has set multiple
TxProfiles with different stack levels, and one or more of these TxProfiles have more than one charging schedule. The Charging
Station combines the first charging schedule of each stack level, the second with the second, and the third with the third.
There were no requirements for the CSMS for this case. If the TxProfiles at different stack levels have a different number of
charging schedules or different charging schedule ids, then it is not clear which charging schedules belong together. Also, ISO
15118 allows only one price schedule per schedule tuple, so the charging schedules that are combined must have the same price
information.
New requirements have been added for the CSMS:
• The CSMS SHALL use the same number of charging schedules and the same chargingSchedule.id values across all stack
levels.
• All charging schedules with a salesTariff SHALL have an identical salesTariff across all stack levels for the same
chargingSchedule.id.
• It is recommended that the Charging Station rejects a SetChargingProfileRequest that does not comply with these
requirements.
2.19.1. Page 281 - K15 - Charging with load leveling based on High Level
Communication - Requirements
New requirements
ID. Precondition Requirement definition Note
K15.FR.23 When CSMS sends CSMS SHALL use the same number of This allows Charging Station to
multiple chargingSchedules, with the same combine the charging schedules of
ChargingProfileTypes of chargingSchedule.id values in the same order, in the different stack levels as described
chargingProfilePurpose = each of these ChargingProfileTypes. in K15.FR.22.
TxProfile with
different stackLevels for
the same transaction
AND
one or more of these
ChargingProfileTypes
have more than one
chargingSchedule
K15.FR.24 K15.FR.23 AND CSMS SHALL use an identical salesTariff in all An SAScheduleTuple in ISO 15118-2
a chargingSchedule chargingSchedules with the same id that contain a contains only one SalesTariff, so the
contains a salesTariff salesTariff, across all stack levels. sales tariffs of charging schedules
that are combined into one
CompositeSchedule cannot be
different.
K15.FR.25 Charging Station Charging Station SHOULD respond with a
receives a SetChargingProfileResponse with status =
SetChargingProfileReque Rejected and a statusInfo with reasonCode =
st with a TxProfile InvalidSchedule.
that, together with the
TxProfiles at other
stack levels for the same
transaction, does not
comply with K15.FR.23
or K15.FR.24
2.20. Page 412 - (2026-02) - Improved description of
UnitOfMeasureType [670]
OCPP 2.0.1 Edition 4 - © Open Charge Alliance 2026 17/45 Errata 2026-11


## Page 21

Field Name Field Type Card. Description
unit string[0..20] 0..1 Optional. Unit of the value. Default = "Wh" if the (default)
measurand is an "Energy" type. This field SHALL use a
value from the list Standardized Units of Measurements
in Part 2 Appendices. If an applicable unit is available in
that list, otherwise a "custom" unit might be used.
multiplier integer 0..1 Optional. Multiplier, this value represents the exponent to
base 10. I.e. multiplier 3 means 10 raised to the 3rd
power. Default is 0.
The multiplier o n l y multiplies the value of the measurand.
I t d o es not specify a conversion between units, for
e x ample, from kW to W.
2.21. Page 460 - (2026-09) - New variable DisabledIdTokenTypes [1363]
A new optional configuration variable has been added in order to allow an operator to disable the use of certain token types for
local authorization.
2.21.1. DisabledIdTokenTypes
Required no
Component componentNa AuthCtrlr
me
Variable variableName DisabledIdTokenTypes
variableAttribu mutability ReadWrite
tes
variableCharac dataType MemberList
teristics
valuesLis List of IdTokenEnumType.
t
Description This configuration variable is used to specifically disable certain supported
idTokens. If absent, all idTokenTypes in AuthCtlr.SupportedIdTokenTypes are
allowed as idToken, but when present, the idTokenTypes configured in
AuthCtlr.DisabledIdTokenTypes cannot be used for local authorization. This
setting does not affect the use of idTokens in RequestStartTransactionRequests.
For example, to disallow MacAddress and EVCCID as idTokens for local
authorization, set AuthCtrlr.DisabledIdTokenTypes = "MacAddress, EVCCID".
A new optional configuration variable has been added to allow an operator to define that the MacAddress of an EV (when available)
is added to the idToken in the additionalInfo field if it is not used as the primary idToken. This can, for example, be used as an
additional check for authorization.
2.21.2. MacAddressInAdditionalInfo
Required no
Component componentNa AuthCtrlr
me
Variable variableName MacAddressInAdditionalInfo
variableAttribu mutability ReadWrite
tes
variableCharac dataType boolean
teristics
Description When AuthCtrlr.MacAddressInAdditionalInfo = true the MacAddress of the EV (if
available) will be added in the additionalInfo field of the idToken that is used for
authorization if that idToken is not of type "MacAddress".
The MacAddress is added in additionalInfo as:
- additionalIdToken with the value of the MacAddress, and
- type = "MacAddress"
OCPP 2.0.1 Edition 4 - © Open Charge Alliance 2026 18/45 Errata 2026-11


## Page 22

2.21.3. Appendix: Add MacAddress to additionalInfo types
The entry has been added to Chapter 6. AdditionalInfo types
MacAddress The MacAddress of EV can be added as additionalInfo to an idToken if
AuthCtrlr.MacAddressInAdditionalInfo = true.
2.22. Page 467 - (2026-09) - New configuration variable
RemoteStartWithoutEvseId [1311]
Defining an optional variable indicating whether the charging station supports remote start without an EVSE ID. This is useful for
CSMS to know whether it can send a RequestStartTransaction without an evseId.
2.22.1. RemoteStartWithoutEvseId
Required no
Component componentNa TxCtrlr
me
Variable variableName RemoteStartWithoutEvseId
variableAttribu mutability ReadOnly
tes
variableCharac dataType boolean
teristics
Description If this variable is true, the Charging Station supports a
RequestStartTransactionRequest without an evseId, which means that it is up to
the Charging Station to select which EVSE to use.
2.23. Page 491 - (2026-09) - New variable
ISO15118Ctrlr.DisableOCSPPrefetching [1362]
Add a variable to disable OCSP response prefetching that is currently mandated by use case M06, which requires the charging
station to prefetch OCSP responses so they are available when the EV checks certificate validity, rather than fetching them on
demand at that point in time.
In practice, apparently an EV never actually requests these OCSP responses to verify certificate validity, likely because CharIN’s ISO
15118-2 implementation guide marks this check as optional on the EV side, which is why many implementations skip it. If
prefetching is truly unused, disabling it removes wasted effort.
A precondition for M06.FR.06 was missing and it did not mention to check the cache before requesting the OCSP status. This has
been added. Requirements M06.FR.07 and M06.FR.10 have now become dependent on the value of
ISO15118Ctrlr.DisableOCSPPrefetching.
New configuration variable
2.23.1. ISO15118DisableOCSPPrefetching
Required no
Component componentNa ISO15118Ctrlr
me
evse * (optional)
Variable variableName DisableOCSPPrefetching
variableAttribu mutability ReadWrite
tes
variableCharac dataType boolean
teristics
OCPP 2.0.1 Edition 4 - © Open Charge Alliance 2026 19/45 Errata 2026-11


## Page 23

Description When this variable is true the Charging Station will not prefetch OCSP responses
anymore as it would have according to use case M06 - GetV2GChargingStation
Certificate Status.
By default, this variable is absent or false in which case standard M06 behaviour
applies.
2.23.2. Updated M06 requirements accordingly
Changed requirements
ID Precondition Requirement definition
Old M06.FR.06 The Charging Station SHALL request and cache the OCSP
status for its V2G certificates.
New M06.FR.06 W h e n an EV request the OCSP status for a The Charging Station SHALL c h eck for its OCSP status in
V2G certificate t h e c a c he first, and if no OCSP status is found or it is too
o ld, Charging Station SHALL request and cache the OCSP
status for its V2G certificates.
Old M06.FR.07 After the Charging Station Certificate has been updated,
The Charging Station SHALL refresh the cached OCSP
data by sending a GetCertificateStatusRequest for the
new certificate, and also for the intermediate certificates.
New M06.FR.07 W hen the Charging Station’s V2G After the Charging Station Certificate has been updated,
c e rtifcate has been updated AND The Charging Station SHALL refresh the cached OCSP
ISO15118Ctrlr.DisableOCSPrefetching is data by sending a GetCertificateStatusRequest for the
a bsent or false new certificate, and also for the intermediate certificates.
Old M06.FR.10 The Charging Station SHALL refresh the cached OCSP
data at least once a week.
New M06.FR.10 If ISO15118Ctrlr.DisableOSCPPrefetching The Charging Station SHALL refresh the cached OCSP
i s absent or false data at least once a week.
2.24. Appendix 3.2 - (2026-06) - Added EnergyRequest to ConnectedEV
[1318]
The current EnergyImport variable uses the attribute values MinSet, MaxSet and Target. However, the ISO 15118 value of
EnergyRequest changes continously during the charging session, whereas a value attribute Target is not supposed to be moving.
The variable EnergyImport represents the initial values at start of the session.
The variable EnergyRequest represents the continuously changing value of the ISO 15118 EnergyRequest. The variable
EnergyRequest has three instances: Maximum, Minimum and Target.
Updated table of optional variables for ConnectedEV for ISO 15118 table
(Updated parts are highlighted)
Variable Unit ISO 15118-2 value ISO 15118-20 value
Voltage and current values: (from ChargeParameterDiscoveryReq unless stated otherwise)
ACCurrent(MinSet) A EVMinCurrent -
ACCurrent(MaxSet) A EVMaxCurrent -
ACVoltage(MaxSet) V EVMaxVoltage -
DCCurrent(MinSet) A - EVMinimumChargeCurrent
DCCurrent(MaxSet) A EVMaximumCurrentLimit EVMaximumChargeCurrent
DCCurrent(Target) A EVTargetCurrent (CurrentDemandReq) EVTargetCurrent (DC_ChargeLoopReq)
DCVoltage(MinSet) V - EVMinimumVoltage
DCVoltage(MaxSet) V EVMaximumVoltageLimit EVMaximumVoltage
DCVoltage(Target) V EVTargetVoltage (CurrentDemandReq) EVTargetVoltage (DC_ChargeLoopReq)
Power, energy and time values:
OCPP 2.0.1 Edition 4 - © Open Charge Alliance 2026 20/45 Errata 2026-11


## Page 24

Variable Unit ISO 15118-2 value ISO 15118-20 value
Power(MaxSet) W EVMaximumPowerLimit (DC) EVMaximumChargePower (AC/DC)
All phases combined.
DischargePower(Max W - EVMaximumDischargePower (AC/DC)
Set) Rated maximum, all phases combined (Actual
discharging power is reported via EVSE)
DischargePower W - EVMaximumDischargePower (AC/DC) (BPT
ChargeLoopReq)
Actual maximum, all phases combined
EnergyImport(MaxSet Wh I nitial value of I nitial value of
) EVEnergyCapacity (DC) EVMaximumEnergyRequest
I s set at beginning of (ScheduleExchangeReq,
s e ssion and is not updated AC/DC_ChargeLoopReq)
d uring the session. It
r epresents the initial
maximum.
EnergyImport(MinSet) Wh - I nitial value of
EVMinimumEnergyRequest
I s set at beginning of (ScheduleExchangeReq,
s e ssion and is not updated AC/DC_ChargeLoopReq)
d uring the session. It
r epresents the initial
minimum.
EnergyImport(Target) Wh I nitial value of Initial value of
I s set at beginning of EVEnergyRequest (DC) EVTargetEnergyRequest
s e ssion and is not updated EAmount (AC) (ScheduleExchangeReq,
d uring the session. It AC/DC_ChargeLoopReq)
r e presents the initial target.
EnergyRequest["Maxi Wh C urrent value of C urrent value of
mum"] EVEnergyCapacity (DC) EVMaximumEnergyRequest
I nstance name "Maximum" (ScheduleExchangeReq,
AC/DC_ChargeLoopReq)
EnergyRequest["Mini Wh - C urrent value of
mum"] EVMinimumEnergyRequest
I nstance name "Minimum" (ScheduleExchangeReq,
AC/DC_ChargeLoopReq)
EnergyRequest["Targe Wh C urrent value of C urrent value of
t"] EVEnergyRequest (DC) EVTargetEnergyRequest
I nstance name "Target" EAmount (AC) (ScheduleExchangeReq,
AC/DC_ChargeLoopReq)
BatteryCapacity Wh EVEnergyCapacity (DC) BatteryCapacity
(AC/DC_ChargeLoopReq.DisplayParameters)
DepartureTime dateTime DepartureTime DepartureTime (ScheduleExchangeReq,
Provided as seconds since message receipt. AC/DC_ChargeLoopReq)
Converted to absolute time. Provided as seconds since message receipt.
Converted to absolute time.
RemainingTimeBulk s RemainingTimeToBulkSoC -
(CurrentDemandReq)
RemainingTimeFull(M s - -
axSet)
RemainingTimeFull s RemainingTimeToFullSoc RemainingTimeToMaximumSOC
(CurrentDemandReq) (AC/DC_ChargeLoopReq.DisplayParameters)
StateOfChargeBulk % BulkSoC -
StateOfCharge(MaxSe % FullSoC MaximumSOC
t) (AC/DC_ChargeLoopReq.DisplayParameters)
StateOfCharge % DC_EVStatus.EVRESSSOC PresentSOC
(AC/DC_ChargeLoopReq.DisplayParameters)
StateOfCharge["Minim% - MinimumSOC
um"] (AC/DC_ChargeLoopReq.DisplayParameters)
I nstance name "Minimum"
OCPP 2.0.1 Edition 4 - © Open Charge Alliance 2026 21/45 Errata 2026-11


## Page 25

Variable Unit ISO 15118-2 value ISO 15118-20 value
StateOfCharge["Targe % - TargetSOC
t"] (AC/DC_ChargeLoopReq.DisplayParameters)
I nstance name "Target"
ChargingCompleteBul boolean BulkChargingComplete -
k
ChargingCompleteFull boolean ChargingComplete ChargingComplete
(AC/DC_ChargeLoopReq.DisplayParameters)
Error status values:
ChargingState
with a memberlist consisting of the following values:
* BatteryOvervoltage - <EVTerminationCode>
* BatteryUndervoltage - …
* ChargingCurrentDeviation FAILED_ChargingCurrentDifferential …
* BatteryTemperature FAILED_RESSTemperatureInhibit …
* VoltageDeviation FAILED_ChargingVoltageOutOfRange …
* ChargingSystemError FAILED_EVRESSMalfunction …
* VehicleShiftPosition FAILED_EVShiftPosition …
* VehicleChargingEnabled - …
* ChargingSystemIncompatibility FAILED_ChargingSystemIncompatibility …
* ChargerConnectorLockFault FAILED_ChargerConnectorLockFault …
NOTE 1: ChargingState variable reports an error status and is not related to the chargingState in a TransactionEventRequest.
NOTE 2: ISO 15118-20 uses the EVTerminationCode from the SessionStopReq message to signal what has caused the session to
end.
Future revisions of ISO 15118-20 will introduce concrete EVTerminationCode values (e.g. urn:iso:std:iso:15118:-
20:EVTerminationCode:ChargerConnectorLockFault).
OCPP 2.0.1 Edition 4 - © Open Charge Alliance 2026 22/45 Errata 2026-11


## Page 26

Chapter 3. Part 3
Currently no new errata for OCPP 2.0.1 part 3.
OCPP 2.0.1 Edition 4 - © Open Charge Alliance 2026 23/45 Errata 2026-11


## Page 27

Chapter 4. Part 4
4.1. Page 10 - (2026-02) - Update handling of unknown message type
[1163]
The sentence about ignoring unknown message types has been improved slightly. It mentioned to ignore the message payload, but
the intention was to ignore the entire message.
Old When a system receives a message with a Message Type Number not in this list, it SHALL ignore the message
paragraph payload. Each message type may have additional required fields.
New When a system receives a message with a Message Type Number not in this list, it SHALL ignore the message
paragraph payload. Each message type may have additional required fields.
4.2. Page 16 - (2026-02) - MessageTypeNotSupported is deprecated
[1161]
As of OCPP 2.1 a message type number that is not supported is silently ignored, as described in section 4.4. This is therefore no
longer a valid error code.
Valid Error Codes
ErrorCode Description
… …
MessageTypeNotSupported (deprecated) A message with a Message Type Number that is not supported by this
implementation.
… …
4.3. Page 16 - (2026-02) - Section 4.4 Extension fallback mechanism
removed [1163]
Section 4.4 "Extension fallback mechanism" is contradictory to section 4.1, which states to ignore unknown message types. It has
therefore been removed.
OCPP 2.0.1 Edition 4 - © Open Charge Alliance 2026 24/45 Errata 2026-11


## Page 28

Chapter 5. Part 5
5.1. Page 25 - (2026-06) - TC_E_39_CS - Only applicable for TxStopPoint Authorized
We already have two other testcases testing the EVConnectionTimeout; TC_E_05_CS for Local and TC_F_04_CS for Remote. TC_E_39_CS was specifically meant to test it in combination with
TxStopPoint Authorized.
Stop transaction options
Old TC_E_39 Deauthorized - timeout M M
New TC_E_39 Deauthorized - timeout C M C-10.2
OCPP 2.0.1 Edition 4 - © Open Charge Alliance 2026 25/45 Errata 2026-11


## Page 29

Chapter 6. Part 6
6.1. General
Currently no errata for Part 6 General.
OCPP 2.0.1 Edition 4 - © Open Charge Alliance 2026 26/45 Errata 2026-11


## Page 30

6.2. Charging Station
6.2.1. Page 23 - (2026-02) - TC_A_20_CS - Added note that the testcase will end
when the SetNetworkProfile is rejected
Test case name Upgrade Charging Station Security Profile - No valid CSMSRootCertificate installed
Test case Id TC_A_20_CS
…
Main (Test scenario)
Charging Station CSMS
1. The Test System sends a SetNetworkProfileRequest
2. The Charging Station responds with a with - configurationSlot is <Configured configurationSlot2> or
SetNetworkProfileResponse <Configured configurationSlot> (the one currently not used for
the active connection)
- connectionData.messageTimeout <Configured
messageTimeout2>
- connectionData.ocppCsmsUrl <ocppCsmsUrl that is not
currently active>
- connectionData.ocppInterface <Configured ocppInterface2>
- connectionData.ocppVersion OCPP20
- connectionData.securityProfile <Configured securityProfile2>
Note: I f t h e C h a rging Station responds with a SetNetworkProfileResponse with status Rejected, then step 3/4 will not be executed.
3. The Test System sends a SetVariablesRequest
4. The Charging Station responds with a SetVariablesResponse with variable.name is "NetworkConfigurationPriority"
component.name is "OCPPCommCtrlr"
attributeValue is <configurationSlot set at step 1>,<previous
configurationSlot>
6.2.2. Page 57 - (2026-04) - TC_B_21_CS - Clarification of charging station reboot
behaviour with ongoing transactions
The test case has been updated to provide clarity on when the changing station is allowed to reboot. The charging station is
expected to reboot either after the transaction has ended or if the transaction ends before the cable is disconnected, once the cable
is disconnected.
Test case name Reset Charging Station - With Ongoing Transaction - OnIdle
Test case Id TC_B_21_CS
Before (Preparations)
Configuration State:
N/a
Memory State:
N/a
Reusable State(s):
State is EnergyTransferStarted
Main (Test scenario)
Charging Station CSMS
1. The Test System sends a ResetRequest
2. The Charging Station responds with a ResetResponse with type OnIdle
3. Execute Reusable State StopAuthorized
OCPP 2.0.1 Edition 4 - © Open Charge Alliance 2026 27/45 Errata 2026-11


## Page 31

Main (Test scenario)
Notes(s) : I f the TxStopPoint contains E nergyTransfer, PowerPathClosed, or Authorized:
T h e t e s t s y stem will wait the <Configured Long Operation Time Out> to determine if the charging station resets because the
t ransaction has ended.
I f t h e c harging station resets proceed to step 7. Else proceed with step 4.
4. Execute Reusable State EVConnectedPostSession
5. Execute Reusable State EVDisconnected
Notes(s): Steps 4 and 5 will only be executed if TxStartPoint does not contain: EnergyTransferStarted, DataSigned, PowerPathClosed,
or Authorized
Notes(s): Step 6 will only be executed if TxStartPoint does not contain: EnergyTransferStarted, DataSigned, PowerPathClosed,
Authorized, or EVConnected is ParkingBayOccupancy
…
Tool validations
* Step 2:
Message ResetResponse
- status Scheduled
* Step 7:
Message BootNotificationRequest
- reason ScheduledReset
* Step 9:
Message: StatusNotificationRequest
- If the transaction was stopped c harging station reset at step 3, then
— for the connector involved in the transaction: connectorStatus Occupied
— for other connectors of this EVSE: connectorStatus Available or Unavailable
Else connectorStatus Available
Message: NotifyEventRequest
- eventData[0].trigger Delta
- eventData[0].component.name "Connector"
- eventData[0].variable.name "AvailabilityState"
- If the transaction was stopped c harging station reset at step 3, then
— for the connector involved in the transaction: eventData[0].actualValue Occupied
— for other connectors of this EVSE: eventData[0].actualValue Available or Unavailable
- Else eventData[0].actualValue "Available"
* Step 11:
Message: SecurityEventNotificationRequest
- type StartupOfTheDevice or ResetOrReboot
Post scenario validations:
- A message to report the state of a connector has been received for all connectors.
6.2.3. Page 63 - (2026-11) - TC_B_24_CS - Missing variable to enable reservations
[1415]
The test case uses the memory state Reserved, but the configuration state did not enable reservations.
ReservationCtrlr.ReservationEnabled is now set to true (if implemented).
Test case name Reset Charging Station - Reserved persists reset
Test case Id TC_B_24_CS
…
OCPP 2.0.1 Edition 4 - © Open Charge Alliance 2026 28/45 Errata 2026-11


## Page 32

Before (Preparations)
Configuration State:
N/a
ReservationCtrlr.ReservationEnabled is true (If implemented)
Memory State:
Reserved for <Configured connectorId>
Reusable State(s):
N/a
6.2.4. Page 65 - (2026-04) - TC_B_41_CS - Clarification of charging station reboot
behaviour with ongoing transactions
The test case has been updated to provide clarity on when the changing station is allowed to reboot. The charging station is
expected to reboot either after the transaction has ended or if the transaction ends before the cable is disconnected, once the cable
is disconnected.
Test case name Reset Charging Station - With multiple ongoing transactions - OnIdle
Test case Id TC_B_41_CS
Main (Test scenario)
Charging Station CSMS
1. The Test System sends a ResetRequest
2. The Charging Station responds with a ResetResponse with type OnIdle
3. Execute Reusable State StopAuthorized for EVSE.id = 1
4. Execute Reusable State EVConnectedPostSession for EVSE.id = 1
5. Execute Reusable State EVDisconnected for EVSE.id = 1
6. Execute Reusable State ParkingBayUnoccupied for EVSE.id = 1
Notes(s):
T h e t e s t s y stem will wait the configured max timeout period to ensure the charging station does not reboot at this point.
7. Execute Reusable State StopAuthorized for EVSE.id = 2
Notes(s) : I f the TxStopPoint contains E nergyTransfer, PowerPathClosed, or Authorized:
T h e t e s t s y stem will wait the <Configured Long Operation Time Out> to determine if the charging station resets because the
t ransaction has ended.
I f t h e c harging station resets proceed to step 11. Else proceed with step 8.
8. Execute Reusable State EVConnectedPostSession for EVSE.id = 2
Note(s):
If TxStopPoint contains one of the following values; Authorized, EnergyTransfer, PowerPathClosed, DataSigned.
Then the transaction will have ended at the EVConnectedPostSession state AND the Charging Station will proceed with resetting
itself. Proceed to step 11
Else proceed with step 9.
9. Execute Reusable State EVDisconnected for EVSE.id = 2
Note(s):
If TxStopPoint contains the value EVConnected.
Then the transaction will have ended at the EVDisconnected state AND the Charging Station will proceed with resetting itself.
Proceed to step 11
Else proceed with step 10
10. Execute Reusable State ParkingBayUnoccupied for EVSE.id = 2
Note(s):
The transaction will end at this state, if it was not ended at an earlier state. Proceed to step 11.
OCPP 2.0.1 Edition 4 - © Open Charge Alliance 2026 29/45 Errata 2026-11


## Page 33

Main (Test scenario)
Notes(s) : S t e p 10 will only be executed if TxStopPoint is ParkingBayOccupancy
11. The Charging Station sends a BootNotificationRequest
12. The Test System responds with a BootNotificationResponse
13. The Charging Station notifies the CSMS about the current
state of all connectors.
14. The Test System responds accordingly.
Tool validations
* Step 2:
Message ResetResponse
- status Scheduled
* Step 11:
Message BootNotificationRequest
- reason ScheduledReset
* Step 13:
Message: StatusNotificationRequest
- If the transaction was stopped c harging station reset at step 3 7, then
— for the connector involved in the transaction: connectorStatus Occupied
— for other connectors of this EVSE: connectorStatus Available or Unavailable
- Else connectorStatus Available
Message: NotifyEventRequest
- eventData[0].trigger Delta
- eventData[0].component.name "Connector"
- eventData[0].variable.name "AvailabilityState"
- If the transaction was stopped c harging station reset at step 3 7, then
— for the connector involved in the transaction: eventData[0].actualValue Occupied
— for other connectors of this EVSE: eventData[0].actualValue Available or Unavailable
- Else eventData[0].actualValue "Available"
Post scenario validations:
- A message to report the state of a connector has been received for all connectors.
6.2.5. Page 102 - (2026-02) - TC_C_14_CS - Clarifications and Additional tool
validations
Test case name Authorization through authorization cache - GroupID equal to MasterPassGroupId.
Test case Id TC_C_14_CS
…
Main (Test scenario)
Charging Station CSMS
…
Note(s): Step 3, 4, and 5 are only executed if the transaction is still running a s determined by the <Configured TxStopPoint> .
OCPP 2.0.1 Edition 4 - © Open Charge Alliance 2026 30/45 Errata 2026-11


## Page 34

Tool validations
* Step 2:
Message TransactionEventRequest
- triggerReason StopAuthorized
- idToken.idToken <Configured masterPass idToken>
- idToken.type <Configured masterPass idTokenType>
If eventType Ended, then:
- transactionInfo.stoppedReason MasterPass
* Step 3, 4, 5:
Message TransactionEventRequest
If eventType Ended , then:
- transactionInfo.stoppedReason MasterPass
Post scenario validations:
- N/a
6.2.6. Page 107 - (2026-02) - TC_C_17_CS - Corrected wrong triggerReason [1113]
Wrong mention of triggerReason in step 5 has been changed to chargingState. Tool validation steps clarified.
Main (Test scenario)
Charging Station CSMS
1. The Test System closes the WebSocket connection AND does not accept a reconnect.
Manual Action: Present valid idToken which is already configured in the Authorization Cache
Note(s): The Test System will wait for 5 seconds
2. The Test System accepts reconnection attempt from the Charging Station.
Note(s):
- The Charging Station will empty its Transaction message queue. This will contain one or more TransactionEventRequest messages
3. The Charging Station sends a TransactionEventRequest
4. The Test System responds with a TransactionEventResponse
with
idTokenInfo.status Invalid (if idToken is not omitted)
3. T h e Charging Stations empties its Transaction message 4. T h e Test System responds with a TransactionEventResponse
queue: TransactionEventRequest
Note(s): Note(s) :
- T h is will contain one or more TransactionEventRequest - T h e Test System will respond to the TransactionEventRequest
messages c o ntaining the idToken, with idtokenInfo.status Invalid
5. The Charging Station sends a TransactionEventRequest with
triggerReason SuspendedEVSE transactionInfo.chargingState 6. The Test System responds with a TransactionEventResponse
SuspendedEVSE
Note(s): S t e p s 5 & 6 can occur before or during the sending of messages from the offline queue (steps 3 & 4).
OCPP 2.0.1 Edition 4 - © Open Charge Alliance 2026 31/45 Errata 2026-11


## Page 35

Tool validations
* Step 5: Step 3:
Message TransactionEventRequest
A message with:
A ll Message(s): TransactionEventRequest
- offline m ust be true
O ne of the Message(s): TransactionEventRequest
- triggerReason Authorized
- idToken.idToken <Configured valid_idtoken_idtoken>
- idToken.type <Configured valid_idtoken_type>
- offline True true
* Step 5:
A message with:
- offline false or omitted
- transactionInfo.chargingState SuspendedEVSE
- triggerReason ChargingStateChanged
6.2.7. Page 96 - 138 - (2026-04) - C Test cases - Updated configuration state
An additional Configuration State setting AuthorizeRemoteStart to true was added to the following test cases:
TC_C_32, TC_C_33, TC_C_34, TC_C_36, TC_C_46, TC_C_37, TC_C_08, TC_C_09, TC_C_12, TC_C_10,
TC_C_11, TC_C_13, TC_C_57, TC_C_27, TC_C_28, TC_C_31, TC_C_29, TC_C_30, TC_C_58
This ensures that the test case does not skip the authorization step when executed with a remote
RequestStartTransactionRequest.
Before (Preparations)
Configuration State:
…
AuthorizeRemoteStart is true (If ReadWrite)
…
6.2.8. Page 102 - 143 - (2026-04) -
TC_C_14_CS/TC_C_45_CS/TC_C_47_CS/TC_C_48_CS/TC_C_49_CS - Removed
configuration variable masterPassGroupId
The <Configured MasterPassGroupId> variable has been removed from the OCTT. The MasterPassGroupId can be generated by the
OCTT when the <Configured masterpass_idtoken_idtoken> is received and returned to the charging station as part of the standard
AuthorizeResponse.
Configuration states have been updated to ensure the Masterpass idToken is configured when necessary.
Before (Preparations)
Configuration State:
TxCtrlr.TxStartPoint should contain Authorized or PowerPathClosed and not contain ParkingBayOccupancy or EVConnected
AuthCtrlr.MasterPassGroupId is <Configured MasterPassGroupId> M asterpass idToken is configured.
Where applicable the AuthorizeResponse and TransactionEventResponse have been updated to return the Generated
masterPassGroupId.
Main (Test scenario)
2. The Test System responds with an AuthorizeResponse with
- idTokenInfo.groupIdToken.idToken <Configured
masterPassGroupId> <Generated masterPassGroupId>
OCPP 2.0.1 Edition 4 - © Open Charge Alliance 2026 32/45 Errata 2026-11


## Page 36

Main (Test scenario)
4. The Test System responds with a TransactionEventResponse
with
idTokenInfo.groupIdToken.idToken <Configured
masterPassGroupId> <Generated masterPassGroupId>
6.2.9. Page 124 - (2026-02) - TC_C_38_CS - Removed memory state
IdTokenCached [1164]
There is no need to call memory state IdTokenCached if the Authorization Cache has been disabled. Thas has therefore been
removed.
Test case name Clear Authorization Data in Authorization Cache - Rejected
Test case Id TC_C_38_CS
…
Before (Preparations)
Configuration State:
AuthCacheEnabled is false (If implemented)
Memory State:
IdTokenCached for <Configured valid IdToken fields>
Reusable State(s):
N/a
[ … ]
NOTE: If the Charging Station supports ISO15118, this testcase needs to be executed using EIM.
6.2.10. Page 150/151 - (2026-02) - TC_C_26_CS - Clarification of main test and
tool validation steps.
Main (Test scenario)
Charging Station CSMS
1. The Charging Station notifies the CSMS about the current
state of all connectors.
2. The Test System responds accordingly.
3. The Charging Stations sends a TransactionEventRequest The 4. The Test System responds with a TransactionEventResponse
C h arging Station empties its Transaction message queue:
TransactionEventRequest
Note(s):
Note(s): - The Test System will respond to the TransactionEventRequest
- The Charging Station will empty its Transaction message queue. containing the idToken, with idtokenInfo.status Invalid
This will contain one or more TransactionEventRequest messages
5. T h e Charging Stations sends a TransactionEventRequest
6. T h e Test System responds with a TransactionEventResponse
Note(s):
- T his will contain chargingState SuspendedEVSE
Note(s) : S t e p s 5 & 6 can occur before or during the sending of messages from the offline queue (steps 3 & 4).
5. 7. Execute Reusable State StopAuthorized
6. 8. Execute Reusable State EVConnectedPostSession
7. 9. Execute Reusable State EVDisconnected
OCPP 2.0.1 Edition 4 - © Open Charge Alliance 2026 33/45 Errata 2026-11


## Page 37

Tool validations
* Step 1:
Message: StatusNotificationRequest
- connectorStatus must be Occupied
Message: NotifyEventRequest
- eventData[0].trigger must be Delta
- eventData[0].actualValue must be Occupied
- eventData[0].component.name must be Connector
- eventData[0].variable.name must be AvailabilityState
* Step 3:
All Message(s): TransactionEventRequest
- offline must be true
O ne of the Message(s): TransactionEventRequest
- chargingState m ust be Charging
* Step 4:
One of the Message(s): TransactionEventRequest
- chargingState must be SuspendedEVSE
* Step 5:
TransactionEventRequest
- chargingState m ust be SuspendedEVSE
Post scenario validations:
N/a
6.2.11. Page 162 - (2026-09) - TC_C_127_CS - Test case removed
This testcase was accidentally added to OCPP 2.0.1 part 6, instead of OCPP 2.1 part 6.
6.2.12. Page 159 - (2026-02) - TC_C_55_CS - Explicit mention of offline
transactions only
Test case name Authorization using Contract Certificates 15118 - Offline - ContractValidationOffline is false
Test case Id TC_C_55_CS
…
Main (Test scenario)
Charging Station CSMS
1. The Test System closes the WebSocket connection AND does not accept a reconnect.
Manual Action: Drive EV into parking bay.
Manual Action: Connect the EV and EVSE.
Note(s): The tool will wait for <Configured Transaction Duration> 6 1 seconds (ISO15118-2 timeout).
2. The Test System accepts the reconnection attempt from the Charging Station after <Configured Transaction Duration> 61 seconds
(ISO15118-2 timeout).
…
Tool validations
…
Post scenario validations:
EV is not authorized and shall not charge:
Charging Station does not send TransactionEventRequest with:
W h i l e offline, the EV is not authorized and shall not charge:
C h arging Station does not send an TransactionEventRequest with:
- offline = true
- triggerReason = Authorized or chargingState = Charging
OCPP 2.0.1 Edition 4 - © Open Charge Alliance 2026 34/45 Errata 2026-11


## Page 38

6.2.13. Page 222 - (2026-06) - TC_E_41_CS, TC_E_42_CS, TC_E_50_CS and
TC_E_51_CS - retry mechanism applied to TransactionEventRequest after
suspending energy transfer on EV side
Due to the complexity of having different TxStartPoints and Charging Station manufacturers also have the option to combine
TransactionEvent triggers in some specific cases, it has been decided that it would be easier to test this testcase by using the
TransactionEventRequest after suspending energy transfer on EV side.
All:
Before (Preparations)
…
Reusable State(s):
State is Authorized
State is EVConnectedPreSession
State is EnergyTransferStarted
Main (Test scenario)
…
Tool validations
* Step 1:
- triggerReason SignedDataReceived
* Step 3:
- triggerReason ChargingStateChanged
- chargingState SuspendedEVSE
* Step 5:
- Needs to be sent a number of times equal to <Configured message_attempts_transaction_event> with an interval of (<Configured
message_attempts_transaction_event_interval> * the number of preceding transmissions of this same message) +
OCPPCommCtrlr.MessageTimeout.Default.
- The Test System waits an additional MessageAttemptsTransactionEvent iteration where the interval is multiplied again, to
validate if the Charging Station stops resending the TransactionRequest message(s).
Post scenario validations:
N/a
TC_E_41_CS:
Main (Test scenario)
Charging Station CSMS
Manual Action: T h e EV suspends the energy transfer.
Note(s): S t e p 1 is repeated for the configured number of times
1. T h e Charging Stations sends a TransactionEventRequest
TC_E_42_CS:
Main (Test scenario)
Charging Station CSMS
Manual Action: T h e EV suspends the energy transfer.
Note(s): T h e tool will ignore the first TransactionEventRequest a n d respond to the second TransactionEventRequest
1. T h e Charging Stations sends a TransactionEventRequest
2. T h e Test System responds with a TransactionEventResponse
TC_E_50_CS:
Main (Test scenario)
Charging Station CSMS
OCPP 2.0.1 Edition 4 - © Open Charge Alliance 2026 35/45 Errata 2026-11


## Page 39

Main (Test scenario)
Manual Action: T h e EV suspends the energy transfer.
Note(s): S t e p 1 and 2 is repeated for the configured number of times
1. T h e Charging Stations sends a TransactionEventRequest
2. T h e Test System responds with a CallError with errorCode
InternalError
TC_E_51_CS:
Main (Test scenario)
Charging Station CSMS
Manual Action: T h e EV suspends the energy transfer.
Note(s): T h e t o ol will send a CallError with errorCode InternalError to the first TransactionEventRequest a n d respond to the second
TransactionEventRequest w ith a TransactionEventResponse.
1. T h e Charging Stations sends a TransactionEventRequest
2. T h e Test System responds with a TransactionEventResponse
6.2.14. Page 265 - (2026-04) - TC_G_11_CS - Clarity provided regarding sending
status notifications of connectors not in use
Additional note and optional test case steps were added to provide clarity regarding when status notifications of the connectors
not in use can be sent.
Test case name Change Availability EVSE - With ongoing transaction
Test case Id TC_G_11_CS
Main (Test scenario)
Charging Station CSMS
1. The Test System sends a ChangeAvailabilityRequest
2. The Charging Station responds with a with operationalStatus Inoperative
ChangeAvailabilityResponse and evse.id <Configured evseId>
3. T h e Charging Station notifies the CSMS about the current
s t a t e of the connectors of the configured evse, that are NOT in
4. T h e Test System responds accordingly.
use.
Note(s) : S t e p 3 a n d 4 are optional and can be sent by the charging station if it chooses to immediately report the status of
c o n nectors of the same EVSE that are NOT in use.
Note(s): Wait for <Configured Transaction Duration>
5. 3. Execute Reusable State StopAuthorized
6. 4. The Charging Station notifies the CSMS about the current
state of the connectors of the configured evse.
7. 5. The Test System responds accordingly.
8. 6. Execute Reusable State EVConnectedPostSession
9. 7. The Charging Station notifies the CSMS about the current
state of the connectors of the configured evse.
10. 8. The Test System responds accordingly.
11. 9. Execute Reusable State EVDisconnected
12. 10. The Charging Station notifies the CSMS about the current
state of the connectors of the configured evse.
13. 11. The Test System responds accordingly.
14. 12. Execute Reusable State ParkingBayUnoccupied
15. 13. The Charging Station notifies the CSMS about the current
state of the connectors of the configured evse.
16. 14. The Test System responds accordingly.
Note(s): Steps 4 , 5 , 7, 8, 10, 11, 13, and 14 6, 7, 9, 10, 12, 13, 15, and 16 will only be executed if the previous step ended the
transaction
17. T h e test system will wait the <configured max timeout period>
Note(s) : I f a l l c o n n e c tors of the configured evse have not yet reported their status, the test system will wait for the configured max
t i m eout period to receive them.
OCPP 2.0.1 Edition 4 - © Open Charge Alliance 2026 36/45 Errata 2026-11


## Page 40

Tool validations
* Step 2:
Message ChangeAvailabilityResponse
- status Scheduled
* Step 3:
F o r a ll connectorId’s of the Configured evseId not in use:
Message: StatusNotificationRequest
- connectorStatus Unavailable
- evseId <Configured evseId>
- connectorId Not <Configured connectorId>
Message: NotifyEventRequest
- eventData[0].trigger Delta
- eventData[0].actualValue "Unavailable"
- eventData[0].component.name "Connector"
- eventData[0].variable.name "AvailabilityState"
- eventData[0].component.evse.id <Configured evseId>
- eventData[0].component.evse.connectorId Not <Configured connectorId>
* S t ep 6, 9, 12, 15: Step 4, 7, 10, 13:
Message: StatusNotificationRequest
- connectorStatus Unavailable
- evseId <Configured evseId>
- connectorId <Configured connectorId>
- when applicable this is also sent for other connectors of the same EVSE
Message: NotifyEventRequest
- eventData[0].trigger Delta
- eventData[0].actualValue "Unavailable"
- eventData[0].component.name "Connector"
- eventData[0].variable.name "AvailabilityState"
- eventData[0].component.evse.id <Configured evseId>
- eventData[0].component.evse.connectorId <Configured connectorId>
- when applicable this is also sent for other connectors of the same EVSE
Post scenario validations:
- A message to report the state of a connector has been received for all connectors o f the configured EVSE.
6.2.15. Page 269 - (2026-04) - TC_G_14_CS - Clarity provided regarding sending
status notifications of connectors not in use
Additional note added to provide clarity regarding when status notifications of the connectors not in use can be sent.
Test case name Change Availability Charging Station - Operative to operative
Test case Id TC_G_12_CS
Main (Test scenario)
Charging Station CSMS
1. The Test System sends a ChangeAvailabilityRequest
2. The Charging Station responds with a with operationalStatus Inoperative
ChangeAvailabilityResponse
3. The Charging Station notifies the CSMS about the current
state of the connectors of the EVSEs that do not have an active
4. The Test System responds accordingly.
transaction.
Note(s) : S t e p 3 a n d 4 are optional and can be sent by the charging station if it chooses to immediately report the status of
c o n nectors of the EVSEs that are NOT in use.
Note(s): Wait for <Configured Transaction Duration>
OCPP 2.0.1 Edition 4 - © Open Charge Alliance 2026 37/45 Errata 2026-11


## Page 41

Main (Test scenario)
5. Execute Reusable State StopAuthorized
…
Note(s): Steps 6, 7, 9, 10, 12, 13, 15, and 16 will only be executed if the previous step ended the transaction
17. T h e test system will wait the <configured max timeout period>
Note(s) : I f a l l c o n n e c tors of the configured evse have not yet reported their status, the test system will wait for the configured max
t i m eout period to receive them.
Tool validations
* Step 2:
Message ChangeAvailabilityResponse
- status Scheduled
* Step 3:
F o r all connectorId’s and evseId’s not in use:
Message: StatusNotificationRequest
- connectorStatus Unavailable
- evseId Not <configured evseId> AND connectorId Not <configured connectorId>
Message: NotifyEventRequest
- eventData[0].trigger Delta
- eventData[0].actualValue "Unavailable"
- eventData[0].component.name "Connector"
- eventData[0].variable.name "AvailabilityState"
- eventData[0].component.evse.id Not <configured evseId> AND eventData[0].component.evse.connectorId Not <configured
connectorId>
* Step 7, 10, 13, 16:
Message: StatusNotificationRequest
- connectorStatus Unavailable
- evseId not 0
- connectorId not 0
Message: NotifyEventRequest
- eventData[0].trigger Delta
- eventData[0].actualValue "Unavailable"
- eventData[0].component.name "Connector"
- eventData[0].variable.name "AvailabilityState"
6.2.16. Page 274 - (2026-06) - TC_G_17_CS - Updated tool and post scenario
validations
The post scenario validation is not applicable for change availability at a connector level and has therefore been removed.
Step 7 validations for other status notifications on the same EVSE have been removed. The charging station will not report
Unavailable for the other connectors of the same EVSE, when a specific connector receives a change availability request.
Test case name Change Availability Connector - With ongoing transaction
Test case Id TC_G_17_CS
…
OCPP 2.0.1 Edition 4 - © Open Charge Alliance 2026 38/45 Errata 2026-11


## Page 42

Tool validations
* Step 2:
Message ChangeAvailabilityResponse
- status Scheduled
* Step 7:
Message: StatusNotificationRequest
- connectorStatus Unavailable
- evseId <Configured evseId>
- connectorId <Configured connectorId>
- when applicable this is also sent for other connectors of the same EVSE
Message: NotifyEventRequest
- eventData[0].trigger Delta
- eventData[0].actualValue "Unavailable"
- eventData[0].component.name "Connector"
- eventData[0].component.evse not omit
- eventData[0].component.evse.id <Configured evseId>
- eventData[0].component.evse.connectorId <Configured connectorId>
- eventData[0].variable.name "AvailabilityState"
- when applicable this is also sent for other connectors of the same EVSE
Post scenario validations:
- A message to report the state of a connector has been received for all connectors.
N/a
6.2.17. Page 401 - (2026-02) - TC_L_07_CS - Path to non-existent firmware
updated
Test case name Secure Firmware Update - DownloadFailed
Test case Id TC_L_07_CS
…
Main (Test scenario)
Charging Station CSMS
1. The Test System sends a UpdateFirmwareRequest
2. The Charging Station responds with a with firmware.installDateTime <Current DateTime - 2 hours>
UpdateFirmwareResponse firmware.location "does_not_exist_download" + <Configured
firmware location> + "_does_not_exist"
firmware.retrieveDateTime _<Current DateTime - 2 hours>
firmware.signingCertificate <Configured signingCertificate>
firmware.signature <Configured signature>
Note(s):
- T h e firmware location is mutated such that
" d o es_not_exist_download" is pre-appended to the file path.
…
6.2.18. Page 337 - 384 - (2026-06) - Renamed Configuration variable
The configuration variable <Configured max time deviation> was renamed to <Configured max clock deviation>.
The following test cases were updated:
TC_K_09_CS, TC_K_21_CS, TC_K_22_CS, TC_K_23_CS, TC_K_28_CS, TC_K_39_CS, TC_K_40_CS, TC_K_41_CS, TC_K_56_CS
OCPP 2.0.1 Edition 4 - © Open Charge Alliance 2026 39/45 Errata 2026-11


## Page 43

6.2.19. Page 737 - (2026-02) - TC_N_52_CS - NotifyEvent steps added
Test case name Set Variable Monitoring - Removing a VariableMonitor
Test case Id TC_N_52_CS
…
Main (Test scenario)
Charging Station CSMS
1. Execute Reusable State EnergyTransferStarted or manually trigger the monitor.
Notes: If componentVariable is set to "Power" or "Current" EnergyTransferStarted will trigger the monitor. If another
componentVariable is chosen a manual action is needed to trigger the monitor.
2. C harging Station sends a NotifyEventRequest
3. T e st System responds with a NotifyEventResponse
2. 4. The Test System sends a ClearVariableMonitoringRequest
3. 5. The Charging Station responds with a with
ClearVariableMonitoringResponse id <monitoringId of monitor set in Memory State>
4. 6. The Test System sends a GetMonitoringReportRequest
5. 7. The Charging Station responds with a with
GetMonitoringReportResponse componentVariable.component <Configured threshold monitor
component variable>
componentVariable.variable <Configured threshold monitor
component variable>
monitoringCriteria ThresholdMonitoring
8. Execute Reusable State StopAuthorized or manually trigger the monitor.
Notes: If componentVariable is set to "Power" or "Current" EnergyTransferStarted will trigger the monitor. If another
componentvariable is chosen a manual action is needed to trigger the monitor.
Note: The Charging Station should not send a request NotifyEventRequest for the cleared monitor
Tool validations
* Step 1: Step 2:
Message NotifyEventRequest
- eventData[0].trigger Alerting
- eventData[0].component <Configured threshold monitor component variable>
- eventData[0].variable <Configured threshold monitor component variable>
- eventData[0].variableMonitoringId <monitoringId of monitor set in Memory State>
* Step 3: Step 5:
Message ClearVariableMonitoringResponse
- clearMonitoringResult[0].status Accepted AND
- clearMonitoringResult[0].id <monitoringId of monitor set in Memory State>
* Step 5: Step 7:
Message GetMonitoringReportResponse
- getMonitoringResult[0].status EmptyResultSet
6.2.20. Page 449 - (2026-02) - TC_M_24_CS - GetCertificateStatusRequest is not
intended to be sent for the V2G leaf certificate
Updated note
Text
Old Note(s): Step 1/2 are repeated for the V2G Charging Station (leaf), the subCA1 and subCA2 certificates.
New Note(s):
- Step 1/2 are e xecuted for both subCA1 and subCA2.
- S t e p 1 / 2 a re not intended to be executed for the V2G Charging Station (leaf), but it is not disallowed.
OCPP 2.0.1 Edition 4 - © Open Charge Alliance 2026 40/45 Errata 2026-11


## Page 44

6.2.21. Page 552 - (2026-02) - TC_O_24_CS - Additions to tool validations
Test case name Set Display Message - Second Alwaysfront priority
Test case Id TC_O_24_CS
…
Main (Test scenario)
Charging Station CSMS
1. The Test System sends a SetDisplayMessageRequest with
2. The Charging Station responds with a message.id <Generated displayMessageId>
SetDisplayMessageResponse
message.priority AlwaysFront
3. The Test System sends a SetDisplayMessageRequest with
4. The Charging Station responds with a message.id <Configured displayMessage2Id>
SetDisplayMessageResponse
message.priority AlwaysFront
6. T h e Charging Station responds with a 5. T h e Test System sends a GetDisplayMessagesRequest with
GetDisplayMessagesResponse id <Configured displayMessageId>
6. 8. The Charging Station responds with a 5. 7. The Test System sends a GetDisplayMessagesRequest
GetDisplayMessagesResponse with
id <Configured displayMessage2Id>
7. 9. The Charging Station sends a
NotifyDisplayMessagesRequest 8. 10. The Test System responds with a
NotifyDisplayMessagesResponse .
Note(s):
- If tbc is True at Step 7 9 then step 7 9 and 8 10 will be repeated
- The message from step 1 is NOT displayed anymore and is replaced by the message from step 5 7.
Tool validations
* Step 2:
Message SetDisplayMessageResponse
- status Accepted
* Step 4:
Message SetDisplayMessageResponse
- status Accepted
* Step 6:
Message GetDisplayMessagesResponse
- status Unknown
* Step 6: Step 8:
Message GetDisplayMessagesResponse
- status Accepted
* Step 7: Step 9:
Message NotifyDisplayMessagesRequest
- requestId <Generated requestId>
Post scenario validations:
- N/a
749
6.2.22. Page 585 - (2026-02) - Reusable state Booted now accepts
StatusNotification Unavailable [1162]
Booted
State Booted
System under test Charging Station
OCPP 2.0.1 Edition 4 - © Open Charge Alliance 2026 41/45 Errata 2026-11


## Page 45

State Booted
Description This state will reset or power cycle the Charging Station, depending on the testcase. The charging station
ends in a state where it is booted back up and is in idle mode.
Before (Preparations)
Configuration State:
N/a
Memory State:
N/a
Reusable State(s):
N/a
Main (Test scenario)
Charging Station CSMS
Manual Action: Power cycle the Charging Station.
OR execute step 1 and 2, depending on the testcase.
1. The Test System sends a ResetRequest
2. The Charging Station responds with a ResetResponse
with status Accepted
3. T h e Charging Station notifies the CSMS about the
u navailability of all connectors. 4. T h e Test System responds accordingly.
Note: T his step is optional.
5. The Charging Station sends a BootNotificationRequest
6. The Test System responds with a BootNotificationResponse
with status Accepted
7. The Charging Station notifies the CSMS about the current
state of all connectors. 8. The Test System responds accordingly.
9 The Charging Station sends a 10 The Test System responds with a
SecurityEventNotificationRequest SecurityEventNotificationResponse
OCPP 2.0.1 Edition 4 - © Open Charge Alliance 2026 42/45 Errata 2026-11


## Page 46

Tool validations
* Step 2:
Message: ResetResponse
- status Accepted
* Step 3:
Message: StatusNotificationRequest
- connectorStatus Unavailable
- evseId not 0
- connectorId not 0
Message: NotifyEventRequest
- eventData[0].trigger Delta
- eventData[0].actualValue "Unavailable"
- eventData[0].component.name "Connector"
- eventData[0].variable.name "AvailabilityState"
* Step 7:
Message: StatusNotificationRequest
- connectorStatus Available
- evseId not 0
- connectorId not 0
Message: NotifyEventRequest
- eventData[0].trigger Delta
- eventData[0].actualValue "Available"
- eventData[0].component.name "Connector"
- eventData[0].variable.name "AvailabilityState"
* Step 9:
Message: SecurityEventNotificationRequest
- type must be StartupOfTheDevice OR ResetOrReboot
Post scenario validations:
State is Booted
OCPP 2.0.1 Edition 4 - © Open Charge Alliance 2026 43/45 Errata 2026-11


## Page 47

6.3. CSMS
6.3.1. Page 668 - 670 - (2026-04) -
TC_C_47_CSMS/TC_C_48_CSMS/TC_C_49_CSMS - Removed configuration
variable masterPassGroupId
The <Configured MasterPassGroupId> variable has been removed from the OCTT. The MasterPassGroupId can be provided to the
OCTT by the CSMS through a SetVariableRequest.
Main (Test scenario)
Charging Station CSMS
Manual action : t r i gger CSMS to set the masterPassGroupId
1. T est System sends SetVariablesRequest with:
2. T h e Charging Station responds with SetVariablesResponse - variable.name = "MasterPassGroupId"
with attributeStatus = Accepted
- component.name = "AuthCtrlr"
- attributeValue = <Specified masterPassGroupId>
Where applicable tool validations mentioning <Configured masterPassGroupId> were replace with the masterPassGroupId
specified through the SetVariablesRequest
Tool validations
* Step 4:
Message AuthorizeResponse
- idTokenInfo.groupIdToken.idToken <Configured masterPassGroupId> < masterPassGroupId from step 1>
* Step 6:
Message TransactionEventResponse
- idTokenInfo.groupIdToken.idToken <Configured masterPassGroupId> < masterPassGroupId from step 1>
Post scenario validations:
- N/a
6.3.2. Page 672 - (2026-06) - TC_C_51_CSMS - Corrected OCSP response and
removed post scenario validations
The OCSP response was previously incorrectly marked as valid, this has now been corrected to indicate a revoked status.
Post-scenario validations have been removed, as they are not applicable to the CSMS.
Test case name Authorization using Contract Certificates 15118 - Online - Local contract certificate validation - Rejected
Test case Id TC_C_51_CSMS
…
Main (Test scenario)
Charging Station CSMS
1. The Test System sends an AuthorizeRequest
With idToken.idToken <Configured valid_idtoken_idtoken> 2. The CSMS sends an OCSP request to responder URL of
iso15118CertificateHashData to check validity
idToken.type <Configured valid_idtoken_type>
iso15118CertificateHashData contains <hashes from configured
(V2G) certificate chain
3. The Test System OCSP service responds that certificate is
valid revoked.
4. The CSMS responds with a AuthorizeResponse
Tool validations
…
OCPP 2.0.1 Edition 4 - © Open Charge Alliance 2026 44/45 Errata 2026-11


## Page 48

Tool validations
Post scenario validations:
EV is not authorized and shall not charge:
Charging Station does not send TransactionEventRequest with:
- triggerReason = Authorized or chargingState = Charging
N/a
6.3.3. Page 842/843 - (2026-09) - TC_M_26_CSMS / TC_M_28_CSMS - Included
iso15118SchemaVersion information
Test case Id TC_M_26_CSMS / TC_M_28_CSMS
…
Main (Test scenario)
Charging Station CSMS
1. The Test System sends a Get15118EVCertificateRequest
With action Update 2. The CSMS responds with a Get15118EVCertificateResponse
iso15118SchemaVersion urn:iso:15118:2:2013:MsgDef
OCPP 2.0.1 Edition 4 - © Open Charge Alliance 2026 45/45 Errata 2026-11
