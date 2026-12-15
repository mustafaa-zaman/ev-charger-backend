# Official OCPP JSON schemas

The JSON files in `v16/` and `v201/` are unmodified copies from the Open Charge Alliance downloads. They are OCA specification material; they are not original project code. Keep these files unmodified and check the OCA publication for errata before changing protocol behavior.

- OCPP 1.6 (all files and errata): https://openchargealliance.org/my-oca/ocpp/ — official ZIP SHA-256 `2a1d80284ca60449e85951fc55bc0538b5d45bd6f97c6d9228745acacb52c11b`; 56 JSON schemas, draft-04.
- OCPP 1.6 Security Whitepaper Edition 4: https://openchargealliance.org/ocpp-info-whitepapers/ocpp-1-6-security-whitepaper-4th-edition/ — official ZIP SHA-256 `158b883e8ee712fd80fad3610b69fad355f7831d7a0ccdd996ce6b5452ce6859`. `JSON_schemas.zip` supplies the two draft-06 `SecurityEventNotification` schemas in `v16/`.
- OCPP 2.0.1 Edition 4 (all files): https://openchargealliance.org/my-oca/ocpp/ — official ZIP SHA-256 `9e025b7d0ef45deb221a7b0bb24b6eb0d199dce8927e1512a8aa75419f511a64`; `OCPP-2.0.1_part3_JSON_schemas.zip` contains 128 JSON schemas, draft-06. The OCA package also contains the September 2026 errata.

The repository must ship `ocpp/schemas/` alongside the compiled `dist/` directory because the runtime validator loads these official files on demand.
