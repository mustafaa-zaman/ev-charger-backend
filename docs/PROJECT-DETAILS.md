# EV Charging Platform — Complete Project Requirements

**Document type:** Project vision, business scope and functional requirements  
**Business model:** CPO + eMSP hybrid EV charging platform  
**Purpose:** A single reference document explaining what the product is, who will use it, how it works and which features it must offer.

> **Scope of this document:** Product idea, user journeys, functional requirements, business rules and operational expectations only. This document intentionally does **not** contain database schemas, table fields, code, folder structures, framework selection, deployment servers, or implementation instructions.
> Product journeys below describe intended capabilities, not current implementation status. The backend currently exposes Auth/User, customer discovery and service, financial read, charging history/SSE and health APIs. OCPP WebSocket transport handles Boot, Heartbeat and connector StatusNotification. Real charging control, remaining OCPP workflows and OCPI journeys remain unimplemented.

---

## 1. Project Overview

The project is a global, multi-organization **Electric Vehicle (EV) Charging Discovery, Booking, Charging and Management Platform**. It will help EV drivers find suitable chargers, see their availability and prices, reserve a charging slot where supported, start and stop charging, follow live charging progress, pay using supported payment methods, and access charging receipts and history.

The same platform will also let **Charge Point Operators (CPOs)** manage their charging locations, charging equipment, availability, pricing, reservations, transactions, customer support and business activity. Direct partners, franchise operators and independent charging companies all use the same organization dashboard, charging backend and access model.

As an **e-Mobility Service Provider (eMSP)**, the platform will later be able to connect with independent external charging networks through OCPI or another agreed integration. External roaming requires a real partner agreement and is not part of the initial direct-organization/OCPP rollout.

The aim is not to create a single-company charger application. The aim is to build a **multi-company charging ecosystem** that can grow from a smaller initial network to many companies, cities, charging locations and device manufacturers without changing the fundamental product concept.

### 1.1 Main product goals

1. Give EV drivers one reliable app for finding and using chargers across supported networks.
2. Make station discovery easy using a map, distance, availability, connector compatibility and transparent pricing.
3. Support the full customer charging journey from discovery to payment and invoice.
4. Allow different charging companies to manage their own charging networks independently.
5. Support chargers from different manufacturers and multiple charging technologies where integrated.
6. Support stations operated by direct organizations initially, with independent third-party networks added through future agreed integrations.
7. Build customer trust through accurate availability, clear charges, receipts, notifications and support.
8. Provide businesses with tools to manage operations, monitor performance and resolve issues.
9. Keep the product scalable in terms of users, stations, partners and charging sessions.
10. Support multiple countries from the outset without putting unconfirmed external-network features into the initial launch scope.

### 1.2 Geographic scope

The platform is designed for multiple countries, currencies, timezones, charging standards and operators. Station addresses use country codes and geographic coordinates. Payment methods vary by market and provider: UPI is supported where available, especially India; card payments use appropriate providers. No country, currency, phone format, tax model or timezone is hard-coded.

---

## 2. Platform Business Model

### 2.1 CPO — Charge Point Operator

A CPO is a business that owns, operates or manages EV charging infrastructure. Direct partners, franchises and independent companies all use the same organizations model, dashboard and backend. Multiple organizations can operate their respective stations without a franchise hierarchy or separate authentication.

Each CPO should be able to:

- Set up its company profile and relevant business information.
- Add and manage charging stations in different areas.
- Register and manage charging devices, charging units and connectors.
- Monitor charger connectivity, status, faults and charging activity.
- Define station opening hours, maintenance closures and availability.
- Set and manage charging tariffs within the platform's pricing rules.
- Enable or disable reservations for eligible resources.
- View sessions, transactions, revenue, reports and customer issues.
- Invite team members and assign appropriate access.
- Provide customers with station details, tariffs and support information.

A company's team must not be able to manage another company's assets or business records unless explicitly authorized.

### 2.2 eMSP — e-Mobility Service Provider

As an eMSP, the platform can later give drivers access to independent external charging networks under agreed integrations. Direct partner/franchise stations are modeled as ordinary organizations in the planned direct-network platform.

The eMSP experience should:

- Present direct-organization stations and, when activated later, integrated external partner stations in a unified discovery experience.
- Clearly identify charging availability, connector details and pricing when supplied by the network.
- Let users initiate and manage charging on supported partner networks when the integration permits it.
- Distinguish first-party charging flows from partner-controlled flows where necessary.
- Show charging history, charges and receipts for supported partner transactions.
- Handle partner-specific capabilities and restrictions without promising unavailable features.

**Important business rule:** A partner charging station can be displayed or controlled only to the extent allowed by the partner integration, data sharing and business agreement. Not every partner will support reservations, remote charging control, live progress or the same payment flow.

### 2.3 Hybrid model

The initial platform operates direct charging companies through one organizations model and OCPP-connected hardware. The customer app discovers eligible public stations across those organizations. External eMSP/OCPI roaming is a future integration stage with separate network ownership and agreed capabilities.

---

## 3. User Types and Their Responsibilities

### 3.1 Guest / visitor

An unregistered visitor may be able to explore public station listings, location details, connector types and publicly available pricing. Starting charging, making reservations, accessing payments and viewing personal history will require authentication.

### 3.2 Registered EV driver / customer

A registered customer uses the mobile application to manage their account, vehicles, charging activity, bookings and payments.

### 3.3 CPO company owner / organization administrator

Manages a charging company, stations, team members, pricing, policies, operational activity and business reporting.

### 3.4 CPO operations manager / station staff

Handles assigned stations, equipment status, reservations, customer issues and permitted operational actions. A station-limited employee can act only at assigned stations and only within their organization role permissions; an organization-wide administrator can manage all own stations.

### 3.5 Platform administrator / super administrator

Oversees the platform, company onboarding, partner integrations, public listings, escalations, financial/operational monitoring, security and platform-level settings.

### 3.6 External network partner (future integration)

A third-party CPO or eMSP network that shares eligible station data or charging capabilities through an agreed integration. Partner-network users do not automatically receive access to another company's internal admin features.

---

## 4. Customer Mobile App — Full Functional Requirements

### 4.1 Account registration and sign-in

- Sign up or sign in using mobile number and OTP.
- Support account verification and secure account sessions.
- Manage basic personal profile: name, phone, email and profile image.
- Allow customers to update supported contact details with appropriate verification.
- Support sign-out and session/device management where exposed in the app.
- Allow customers to view applicable terms and privacy policy.
- Provide a suitable account deletion/request process subject to legal retention obligations.
- Optional additional login providers can be introduced later if explicitly approved.

### 4.2 Customer home screen

The home screen should make the user's next action simple:

- Open the nearby charger map immediately or through a prominent shortcut.
- Show nearby charging locations, with useful availability and distance information.
- Provide search and charger-filter access.
- Give access to active charging, upcoming reservations, wallet and previous sessions.
- Surface relevant service alerts and notifications.
- Avoid clutter that distracts from finding or using a charger.

### 4.3 Nearby charging station map

This is a **core feature**.

- Request location permission with an understandable explanation.
- Display stations near the customer's current location on a map.
- Support viewing another city or searched location without requiring live location access.
- Display station markers based on location coordinates.
- Show meaningful station status: available, busy, unavailable, faulted or status unknown, using the latest reliable information.
- Distinguish stations owned/operated on the platform from partner-network locations where helpful.
- Show station name, approximate distance, availability and price indication on marker selection.
- Allow a customer to open the complete station detail page from the map.
- Support moving and zooming the map to explore stations in another area.
- Refresh nearby results when the visible map area changes or the customer explicitly refreshes.
- Avoid showing outdated availability as guaranteed real-time information.
- Offer list view as an alternative to map view.
- Avoid duplicate markers for the same physical station even if it has multiple chargers/connectors.

**Map-marker decision:** A marker represents a **physical charging location**, not every individual connector. Connector-level detail appears inside the station view.

### 4.4 Search and filters

Customers should be able to search by:

- City, area, address or station name.
- Charging company or supported network.
- Connector standard/type (for example, CCS2, Type 2, CHAdeMO or another supported standard).
- AC or DC charging.
- Charging power / speed.
- Currently available charging points.
- Price / tariff indicators.
- Station opening status or 24-hour availability.
- Compatibility with the selected customer vehicle.
- Available amenities where those details are provided.
- Reservation availability where supported.

Filters should combine sensibly and provide a clear option to reset them. Stations with missing partner data should not be incorrectly marked as matching a filter.

### 4.5 Charging station details

Each station page should include, where available:

- Station name and operating company/network.
- Full address, location pin, map preview and directions.
- Distance from selected/current location.
- Contact or support information.
- Station images and description.
- Opening hours and exceptional closures.
- Amenities, such as parking, restrooms or nearby facilities.
- Number of charging points and connectors.
- Connector standards, AC/DC, maximum rated power and other useful specifications.
- Current connector-level availability and last status update.
- Charging prices and fee conditions before the customer starts.
- Reservation eligibility and available reservation options.
- Customer ratings/reviews, subject to moderation.
- Favorite/unfavorite control.
- Start-charging or reserve actions, only where the platform supports them.
- Clear notice if a partner station supports discovery only and charging must be completed externally.

### 4.6 Navigation to a station

- Provide a directions/navigation action from station detail.
- Open a supported navigation experience with the station destination.
- Support routing from the user's chosen location where feasible.
- The app should not claim guaranteed road distance or travel time unless the selected navigation service provides it.

### 4.7 Vehicle management

- Add one or more EVs to the customer's account.
- Choose vehicle brand and model from a maintained catalog when available.
- Optionally enter a vehicle nickname and registration details.
- Set a default vehicle.
- Edit and remove vehicles.
- Show or infer supported charging connector standards and relevant vehicle charging capabilities.
- Use the selected vehicle to help filter compatible charging points.
- Allow customers to inspect stations even when vehicle details are incomplete.
- Make compatibility a helpful advisory feature; do not imply all vehicles with the same connector charge at the same speed.

### 4.8 Start charging — QR and app flow

- Scan a QR code displayed at a supported station/charger/connector.
- Resolve the scanned code to an authentic registered charging location/resource.
- Show the station, selected charger/connector, availability and applicable prices before confirmation.
- Allow customers to start charging from station detail when supported.
- Ask the customer to confirm any required vehicle, payment method or wallet funding conditions.
- Prevent starting an unavailable, reserved, incompatible or unauthorized charging point.
- Display an understandable progress state while the charger is receiving/processing the request.
- Confirm that charging has actually started only after reliable charger/network confirmation.
- Handle rejected, timed-out, duplicate and interrupted start requests gracefully.
- Support RFID or another authorized charging token where the operator/network supports it.

### 4.9 Live charging screen

During a charging session, customers should be able to see the information actually provided by the charger or partner network:

- Current charging state.
- Charging start time and elapsed duration.
- Energy delivered in kWh.
- Current power, where available.
- Estimated running cost based on known tariff and metering data.
- Relevant warnings or charger interruption notices.
- A stop-charging action where remote stop is supported.
- A visible status if the charger/network is temporarily unreachable.

Cost projections should be clearly distinguished from the final billed amount. The app must not fabricate battery percentage or expected completion time if the charger/vehicle does not provide reliable data.

### 4.10 Stop charging and session completion

- Allow users to request remote stop where available.
- Show that stop is being processed until confirmation is received.
- Support the case where charging stops at the charger, by the vehicle or because of a fault.
- Record the final energy, duration and calculated amount once verified.
- Show session completion summary and payment status.
- Explain any pending settlement, delayed meter reconciliation or payment failure.
- Provide access to receipt/invoice when issued.
- Prevent duplicate billing from repeated stop commands or callback events.

### 4.11 Charger reservations

Reservations are **included in project scope**.

- Show reservable charging stations/resources when supported by the operator and equipment.
- Let customers choose an available reservation date/time or valid slot.
- Show applicable reservation fees, cancellation rules, grace periods and any restrictions before booking.
- Allow reservation confirmation, viewing, cancellation and status tracking.
- Show upcoming and past reservations.
- Notify customers about confirmation, approaching time, expiry and cancellation.
- Prevent overlapping reservations for the same resource/time.
- Handle no-show, late arrival, expiry and conversion from reservation to charging session.
- Support optional reservation charges or refunds when the operator's policy requires them.
- Clearly state when reservations are unavailable on a third-party network.

### 4.12 Payments — region-supported methods, including UPI and cards

- Support UPI where available through a suitable regional provider; do not assume global availability.
- Support debit/credit card payments through an appropriate authorized payment provider for each market.
- Support wallet payment where enabled and permitted.
- Show the final charge, payment status and transaction reference.
- Support payment retry after a failure without creating duplicate charges.
- Support refunds and partial refunds where applicable.
- Display historical payments and their statuses.
- Avoid exposing or storing sensitive card credentials within the app's own business systems.
- Handle differences between advance authorization, final settlement and charging-session completion.

### 4.13 Customer wallet

The wallet is **included in project scope**.

- Display wallet balance in the applicable currency.
- Support adding money through enabled payment methods.
- Display credit/debit history and descriptions.
- Allow wallet balance to be used for eligible charging charges and reservation fees.
- Show pending, successful, reversed or failed wallet transactions appropriately.
- Prevent negative balance, duplicate debit and double spend.
- Support refund or reversal flows according to policy.
- Clearly disclose any restrictions on wallet use, expiration or refunds where applicable.

**Policy dependency:** Wallet issuance, stored-value restrictions, transfers and cash withdrawal must comply with applicable  payment regulations. Customer-to-customer transfer and cash withdrawal are **not** confirmed product requirements.

### 4.14 Pricing transparency

- Show the applicable charging price before a session begins whenever available.
- Support pricing by energy, time, flat/session fee, parking/idle fee or a valid combination.
- Display taxes, minimum fees and relevant restrictions where known.
- Explain that estimated totals may change with actual duration or delivered energy.
- Preserve the applicable pricing terms for each completed charging session.
- Clearly identify unknown pricing for partner networks rather than displaying a guessed price.

### 4.15 Charging history and invoices

- List current and previous charging sessions.
- Allow filtering or sorting by date, station or status.
- Show station name, charging date/time, energy delivered, duration, amount and status.
- Allow opening individual session details.
- Provide invoice/receipt viewing and download for issued documents.
- Show refunds or billing adjustments separately and understandably.
- Include third-party partner sessions that are available to the platform under integration agreements.

### 4.16 Favorites and reviews

- Save frequently used stations to favorites.
- View and remove favorites.
- Allow customers to rate/review eligible stations.
- Provide reasonable review moderation and abuse reporting.
- Prefer verified charging experiences for trust-sensitive ratings.
- Prevent a customer from reviewing a location they are not authorized to review if verified-only reviews are enabled.

### 4.17 Coupons and promotional offers

- Enter a valid coupon or apply an eligible offer.
- Explain discount amount, minimum spend, validity and limits.
- Support fixed and percentage discounts.
- Prevent reuse beyond configured redemption limits.
- Display discount and final amount in checkout/session summary.
- Handle any coupon reversal necessary after cancellation/refund.

### 4.18 Notifications and alerts

- Push notifications for reservation confirmation, reminders and cancellation.
- Charging start, interruption and completion notices.
- Payment success, payment failure, refund and invoice notices.
- Relevant service or station availability updates where enabled.
- In-app notifications with read/unread status.
- Communication preferences for nonessential messages.
- Transactional/critical notifications should follow applicable consent and regulatory rules.

### 4.19 Support and issue reporting

- Find help/FAQs and contact platform or CPO support as appropriate.
- Report a charger issue, failed start, payment error, reservation problem or billing discrepancy.
- Attach relevant station/session/payment references to a support request.
- Track support request status and communicate with support.
- Route issues to the responsible operator or platform team.
- Provide escalation for unresolved issues.

---

## 5. CPO Company Portal — Functional Requirements

### 5.1 Organization onboarding and profile

- Create or onboard a charging operator organization.
- Maintain company name, brand/logo, contact, operating regions and applicable legal/billing details.
- Manage company-level policies and supported customer features.
- Support approval/suspension workflows controlled by the platform.
- View organization profile and operational status.

### 5.2 Staff and access management

- Invite employees/team members.
- Assign appropriate company roles and permissions.
- Allow a person to belong to more than one organization where authorized.
- Restrict staff to the stations and functions they are permitted to manage.
- Revoke access when staff leave.
- Keep audit history for sensitive operator actions.

### 5.3 Station management

- Add and edit charging stations.
- Provide complete location address, latitude and longitude/map location.
- Add descriptions, images, amenities and support information.
- Configure visibility/public listing status.
- Set 24-hour or scheduled opening hours.
- Configure holidays, temporary closures and maintenance periods.
- Activate/deactivate a station without losing historical charging records.
- Manage multiple stations under one company across many cities.

### 5.4 Charger and connector management

- Register charging devices from different supported manufacturers.
- Set or import identifying information such as device ID, model and serial number.
- Represent the charging units and connectors exposed by the device.
- Configure connector standards, power characteristics and availability.
- Associate charging devices with their correct physical station.
- View online/offline state, heartbeat/last contact and fault information.
- Track firmware and equipment-related diagnostics where supported.
- Disable or mark equipment unavailable for maintenance.
- Prevent unauthorized control of another company's chargers.

### 5.5 Live station operations

- Dashboard of station and charger availability.
- Identify currently charging, available, reserved, faulty and offline equipment.
- View active sessions and operational alerts.
- Start/stop or assist sessions only where permissions, device capabilities and policies allow.
- Monitor recent charger events and service interruptions.
- Recognize stale data rather than showing false availability.

### 5.6 Tariff and pricing management

- Create charging tariffs for eligible stations/charging resources.
- Support per-kWh, per-time, flat and idle/parking charging components.
- Set currency, tax treatment, effective dates and applicable conditions.
- Preview how a tariff is displayed to customers.
- Prevent unclear or conflicting tariff assignments.
- Maintain historical pricing for completed transactions.

### 5.7 Reservation operations

- Enable reservations for eligible stations/resources.
- Set reservation duration, lead time, fees, grace periods, cancellation rules and no-show policy.
- View upcoming/current/expired/cancelled reservations.
- Manage reservation-related customer issues.
- Prevent overbooking and conflicts with active charging sessions.
- Make it clear when a particular charger cannot honor reservations.

### 5.8 Charging sessions and transactions

- View active and historical sessions by station, device, customer reference and time.
- Inspect session start/stop states, energy delivered, tariff and total amount.
- Identify failed, interrupted or reconciliation-pending sessions.
- Review customer payment status within granted access.
- Handle authorized adjustments, disputes and refunds with audit history.
- Export relevant business records where policy allows.

### 5.9 Reporting and analytics

Useful operator reports should include:

- Total stations, charging devices and connectors.
- Online/offline and available/busy/faulted equipment.
- Charging sessions over time.
- Energy delivered (kWh).
- Gross charging value, payments and refunds as distinct metrics.
- Station-level performance and utilization.
- Revenue/collection reporting with clear definitions.
- Reservation usage and cancellation/no-show activity.
- Common error/fault categories and support volumes.

Reports must differentiate confirmed accounting results from estimated/unreconciled activity.

### 5.10 Support and maintenance visibility

- Receive and respond to appropriate customer support tickets.
- Review issues linked to stations, devices and sessions.
- Flag faulty equipment and service interruptions.
- Record operator-side issue notes and actions.
- Escalate complex platform or partner issues as needed.

---

## 6. Platform Super Admin — Functional Requirements

### 6.1 Global oversight

- Overview of users, companies, stations, charging devices, sessions and key operational metrics.
- View overall system and network activity with suitable access controls.
- Monitor issues such as unusually high failed-start rates or unavailable stations.
- Inspect future partner integration health when external networks are activated, and current session/payment reconciliation.

### 6.2 Company and access governance

- Approve, suspend or manage CPO organizations.
- Maintain platform-level user and administrator access.
- Review company-level policy violations or reported abuse.
- Support appropriate platform administrative actions with audit trails.

### 6.3 Charging network oversight

- View stations and equipment across registered organizations.
- Address duplicate/incorrect station listings and location quality.
- Review network availability and protocol-related failures.
- Ensure station/customer information is not misleading.

### 6.4 Payments and customer disputes

- Monitor payment processing problems and unresolved refunds.
- Review charging-billing reconciliation exceptions.
- Access dispute/support records under permitted roles.
- Avoid unauthorized editing of completed financial records.

### 6.5 Partner management

- Onboard, suspend or manage external charging network partners.
- Record partner capabilities and operational restrictions.
- Review location sync quality, transaction availability and reported issues.
- Distinguish third-party data quality problems from platform-owned station errors.

### 6.6 Content and customer operations

- Manage support escalations.
- Moderate customer reviews and public station content where appropriate.
- Manage approved platform-wide promotional programs if enabled.
- Configure approved customer-facing service information and notifications.

---

## 7. Partner Network / Roaming Requirements (future external integration)

### 7.1 Partner station discovery

- Import or receive eligible partner charging locations.
- Display their location, operator, connectors, availability and tariffs where shared.
- Refresh information according to the partner's update capabilities.
- Mark outdated/unavailable partner data clearly.
- Avoid creating duplicate physical locations in customer results when multiple feeds refer to the same place.

### 7.2 Partner charging experience

- Support partner authorization and start/stop functions when the partner permits them.
- Show a clear unsupported-action message when a feature is not provided.
- Associate partner session records with the correct customer.
- Display energy, charges and completion details received through the integration.
- Handle delayed updates, inconsistent data and reconciliation issues.

### 7.3 Partner settlement and records

- Maintain clear records of the operator responsible for the energy transaction.
- Support exchange or receipt of charge detail records where required.
- Distinguish what the customer pays from what may be settled between commercial partners.
- Provide traceability for duplicate, delayed or disputed partner charging sessions.

### 7.4 Capability-based product behavior

Each integrated network may support only some of these actions: discovery, live availability, tariff viewing, booking, authorization, remote start/stop, live metering, final charge and receipt. **The customer app must show only supported actions once an external integration is activated.**

---

## 8. Core End-to-End Customer Journeys

### Journey A — Find and use a nearby charger

1. Customer opens the app and grants location access (or chooses another location).
2. Nearby stations appear on the map.
3. Customer filters by compatible connector, availability, charging speed or price.
4. Customer selects a station and views its details.
5. Customer navigates to the station.
6. Customer selects a supported charging resource or scans its QR code.
7. App displays applicable charging terms and any payment requirement.
8. Customer requests charging start.
9. Charger/network confirms charging has started.
10. Customer follows live progress and running cost indication.
11. Customer or charger ends the session.
12. Final charging information is reconciled, payment is captured or completed and a receipt/invoice is made available.
13. The session appears in charging history.

### Journey B — Reserve a connector

1. Customer selects a station that supports reservations.
2. Customer reviews eligible time slots, fees and cancellation rules.
3. Customer books and receives confirmation.
4. The reservation appears in upcoming bookings and reminders are sent.
5. Customer arrives during the permitted period and starts charging.
6. Reservation transitions to a charging session.
7. If the customer cancels, arrives late or does not appear, relevant policy is applied and any fees/refunds are shown.

### Journey C — Pay using wallet or a supported provider method

1. Customer reviews applicable amount or payment authorization.
2. Customer selects wallet or an enabled regional provider method, such as UPI or card.
3. Payment is initiated through the approved provider or wallet process.
4. Payment outcome is confirmed without duplicate charges.
5. Customer receives an updated transaction record.
6. Any required correction or refund is processed with clear status and history.

### Journey D — Partner-network charging (future external integration)

1. Customer views an integrated partner station.
2. App shows the features the partner actually supports.
3. Customer selects a permitted charging action.
4. Platform coordinates authorization with the partner.
5. App tracks available partner session events and clearly marks delayed information.
6. The session and billing details are recorded when confirmed by the partner.
7. Customer can view available history and receipt information.

### Journey E — CPO resolves a failed charging attempt

1. Customer reports that charging did not start.
2. CPO/support team locates the relevant station, device and attempted session.
3. Team checks current device status and recent operational activity.
4. If appropriate, staff perform an authorized action or escalates the hardware fault.
5. Any payment authorization, wallet hold or reservation fee is reconciled.
6. Customer receives an understandable update and the issue is closed with an audit trail.

---

## 9. Charging and Reservation Business Rules

### 9.1 Charging availability

- Availability belongs to actual charging equipment/connectors, not just a location name.
- A station may have a mixture of available, charging, faulty, reserved and offline connectors.
- A disconnected charger must not automatically appear available just because its last known state was available.
- An available connector may still be unsuitable for a customer's vehicle or charging requirements.

### 9.2 Session lifecycle

- Starting and stopping charging are asynchronous physical operations.
- A requested action is not the same as a completed action.
- Avoid multiple active charging sessions on the same physical charging resource.
- Retain information for interrupted or failed sessions; do not silently discard them.
- Distinguish delivered energy from estimated energy.
- Protect against duplicate external messages and duplicate charges.

### 9.3 Reservation eligibility

- Reservation is enabled per operator and eligible charging resource.
- A successful reservation means the resource/time is committed according to operator rules, not merely that the customer selected a date.
- Do not allow conflicting reservations for the same resource and time.
- Rules for advance reservation, grace periods, cancellation, no-show fees and refunds must be displayed before booking.
- Some partner networks or hardware may not support reservations; those resources must not display a functional booking action.

### 9.4 Prices and billing

- Prices shown before charging must be as transparent as the applicable tariff allows.
- Final billing must reflect verified session data and applicable tariff rules.
- Taxes, idle fees and any other charges must be distinguishable when applicable.
- Historical sessions must retain their actual charging terms even if a CPO later edits a tariff.
- Corrections and refunds are recorded as adjustments, not by silently rewriting prior history.

### 9.5 Customer accounts and permissions

- One customer identity may use multiple direct organizations and, later, supported external partner networks.
- A user can also be an employee/administrator of a CPO without losing their customer account.
- Company teams may only access their own authorized business records.
- Platform super admins require explicitly controlled permissions.

---

## 10. Expected Product Screens and Modules

These are feature-level screen groups; they are **not** a UI design specification.

### Customer app

1. Welcome / onboarding
2. Mobile login and OTP verification
3. Home / nearby charging map
4. Search and filters
5. Station list
6. Station details
7. Vehicle list / add-edit vehicle
8. QR scanner / charging resource selection
9. Charging confirmation / start progress
10. Live charging session
11. Charging completed / session summary
12. Reservations / booking / booking details
13. Wallet / add funds / transactions
14. Payment selection / payment status
15. Charging history and session details
16. Invoice / receipt details
17. Favorites
18. Reviews
19. Notifications
20. Support / FAQs / ticket details
21. Profile / account settings

### CPO operator portal

1. Organization profile and settings
2. Dashboard
3. Stations list / create / edit
4. Station detail and availability
5. Charging device and connector management
6. Live sessions and charging history
7. Tariff management
8. Reservations
9. Payments, invoices and business records
10. Analytics / reports
11. Customer issues / support
12. Team members / roles
13. Charger alerts and diagnostics

### Platform administrator portal

1. Global overview
2. Organization onboarding and management
3. Users and administrative access
4. All stations and network health
5. Partner integrations and capabilities
6. Charging/session exceptions
7. Payment/refund and billing exceptions
8. Support escalations
9. Public content / review moderation
10. Platform notifications and settings

---

## 11. Operational and Quality Expectations

### 11.1 Reliability

- The customer must not see a charging session marked successful until confirmed by the equipment/network.
- Temporary charger disconnection must be handled without losing session identity.
- Payment and wallet flows must be protected from accidental duplication.
- Partner data should be visibly marked stale when it cannot be refreshed.
- Users should see understandable errors and actionable next steps.

### 11.2 Performance and scalability

- Nearby station search must remain responsive as the number of locations grows.
- Live charging must support many concurrent customer sessions.
- The platform must support multiple independent companies and partner networks.
- High-volume charging and operational activity should not make ordinary customer screens unusable.
- Scaling the product must not depend on one specific cloud or hosting company.

### 11.3 Security and privacy

- Secure authentication and account verification.
- Appropriate protection of personal contact and vehicle information.
- Strict separation of company data and permissions.
- Secure charger authorization and administrative controls.
- Payment information handled by authorized payment providers.
- Clear privacy, consent and customer data handling practices.
- Sensitive administrative and financial actions recorded for accountability.

### 11.4 Accuracy and transparency

- Display trustworthy charger availability or indicate when it is unknown.
- Clearly distinguish estimated charging costs from final charges.
- Do not claim unsupported hardware, reservation or roaming capabilities.
- Provide understandable billing, refund and support records.

### 11.5 Accessibility and usability

- Mobile-first, easy-to-use customer interface.
- Clear charger status, connector labeling and pricing descriptions.
- Readable information during outdoor use and travel.
- Helpful empty states when no chargers match selected filters.
- Guidance when location permission or network connectivity is unavailable.
- Room for localization; English is a suitable initial interface language, with additional  languages subject to product priorities.

---

## 12. Scope Boundaries and Future Opportunities

The features documented in Sections 4–10 describe the product vision. The planned direct-network scope covers organizations and OCPP-connected chargers; these operational APIs are not yet implemented. All external-network/OCPI journeys in Section 7 and Journey D are a confirmed future integration capability, activated only after partner agreements and technical workflows are defined. Hardware, payment and tax-dependent features require validation before activation.

The following are **future opportunities, not confirmed initial deliverables**:

- Fleet account management and consolidated corporate billing.
- Monthly subscriptions, memberships or loyalty points.
- Advanced long-distance EV route planning with charging-stop optimization.
- Smart charging / electricity load balancing.
- Dynamic energy pricing based on grid demand.
- ISO 15118 Plug & Charge certificate management.
- Vehicle-to-grid (V2G) / bidirectional charging.
- Charger installation project management.
- Maintenance inventory, technician dispatch and spare-part tracking.
- Customer-to-customer wallet transfers or wallet cash withdrawals.
- Additional country launches and local payment methods beyond confirmed providers.

These can be discussed later without confusing the initial product definition.

---

## 13. Dependencies and Items That Require Business Confirmation

These are **not missing ideas**; they are policies and external capabilities that cannot safely be assumed before actual integration and launch decisions:

| Item | What must be confirmed |
|---|---|
| Charger manufacturers and models | Which specific hardware brands/models will be connected first and which remote actions they support |
| CPO onboarding | Whether organizations are self-service, platform-approved or invitation-only |
| External partner networks (future stage) | Actual roaming providers, commercial agreements and permitted features |
| Reservation policy | Maximum advance period, slot duration, grace period, fees and cancellation policy |
| Payment provider | Selected processors by market and supported payment modes |
| Wallet model | Applicable regulatory classification, limits, funds handling and refund policy |
| Taxes and invoicing | Correct local tax treatment and required legal invoice fields by jurisdiction |
| Platform monetization | A commission rate per organization with manual payout records is implemented. The actual rates, SaaS subscription and other operator fees remain open |
| Support responsibilities | Which issues belong to the operator, partner or central platform team |
| Customer reviews | Whether only verified sessions qualify and what moderation policy applies |
| UI languages | Initial launch language(s) and subsequent localization priorities |
| Data/privacy retention | Retention, deletion and legal compliance policies |

None of these items should be silently invented in technical design or shown to customers as guaranteed functionality.

---

## 14. Project Completion Criteria

The product can be considered functionally ready for an agreed launch when:

- Customers can register, manage vehicles and discover nearby eligible stations.
- Map/list search correctly shows global station locations, connector information and reliable status.
- The supported charger hardware can be registered and monitored by its CPO.
- A customer can complete a confirmed charging journey on OCPP-connected direct-organization hardware.
- Pricing, charging progress, session history and final billing are consistent.
- Enabled market-appropriate provider and wallet payments work safely and support reconciliation.
- Eligible charger reservations can be booked, managed and cancelled according to policy.
- Customers can access appropriate invoices/receipts, alerts and support.
- CPO teams can manage their own stations, tariffs, sessions and authorized staff.
- Platform administrators can oversee organizations and critical incidents; future partner connections are added when agreed.
- When external integrations are activated later, they expose only verified partner discovery/charging capabilities.
- Initial failure cases (offline charger, command timeout, failed payment, duplicate callback, cancellation and refund) have defined handling; stale external partner status is covered when integrations activate.
- The platform meets agreed security, reliability, performance and operational acceptance standards.

---

## 15. One-Paragraph Project Summary

**The EV Charging Platform is a global, multi-organization EV charging ecosystem for direct CPO operations, with future eMSP roaming through independent external networks. Drivers use a single mobile app to find nearby compatible charging stations, check connector availability and pricing, navigate to stations, reserve eligible charging points, start and stop charging through QR/app/RFID where supported, monitor live sessions, pay through region-supported methods such as UPI/cards or wallet, and access invoices, history, notifications, favorites, reviews and support. Charging companies use an operator portal to manage stations, chargers, connectors, tariffs, reservations, sessions, employees, reports and customer issues. A platform administrator oversees organizations and critical operations; external charging-network integrations are a future stage. The system must reflect real hardware and partner capabilities, protect payments and customer data, maintain accurate operational records, and scale independently of a particular hosting provider.**

---

**End of Project Requirements Document**
