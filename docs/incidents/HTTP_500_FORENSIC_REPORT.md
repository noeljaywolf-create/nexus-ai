# HTTP 500 Forensic Report — index

The detailed evidence-first investigation is in [`AI_ASSIST_HTTP_500_FORENSIC_REPORT.md`](./AI_ASSIST_HTTP_500_FORENSIC_REPORT.md).

**Summary:** the assistant endpoints were not the remaining source of HTTP 500. A sweep of workspace `12345` reproduced three 500s in the integrations/ads read paths, caused by undecryptable stored credentials and untyped Google token errors. All three were fixed with fault-isolated credential handling and controlled HTTP states (200 with `credentials_invalid`, or 409/429/503), proven by `npm run test:credential-decryption` (7/7) and a 50-endpoint sweep with zero 500s.

**Status:** RESOLVED for the reproduced failures. See the detailed report for the evidence gap (the original browser click was not captured before log rotation) and remaining credential-recovery blockers.
