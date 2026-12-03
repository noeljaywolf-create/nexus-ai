# Retailer enquiry → order (fictional Inbox demo)

Open `/inbox?demo=retailer` while signed in. Or choose **Open retailer demo** in the Shared Inbox. The fixture is isolated in browser session storage; the selected live workspace is unchanged. No WhatsApp, order, inventory, or analytics API is called by this demo.

1. **Reset story** (or **Reset to new enquiry**) to show the unassigned stock enquiry and **Needs reply**. Backup: [01-new-enquiry.png](01-new-enquiry.png).
2. **Assign to me**. The header changes to **Demo staff member (you)**; it still says **Needs reply**.
3. **Simulate reply + customer response**. The prefilled example reply and “Yes, please.” appear in that order, with the reply marked **Simulated · not delivered**.
4. **Link sample order**. On a wide screen, use **Linked orders → Link sample order · 2 × 5L tins** in the customer panel. On a narrower screen, use **Link sample order** above the messages (or **Details** to open the same customer panel). The linked order is **Pending**, price unconfirmed, demo data only. Backup: [02-pending-linked-order.png](02-pending-linked-order.png).

The expandable **Four proposed analytics events (not sent)** lists `enquiry_received`, `enquiry_assigned`, `reply_sent`, and `order_linked`. Proposed payloads include only `event` and the same opaque `enquiry_id`. They are not transmitted or persisted as analytics; no message text, name, or phone number is included.

The screenshots were captured with a local test-only authentication proxy using a fictional test account. That proxy blocked every API endpoint except mocked `/auth/me`. They depict the Inbox demo, not a live tenant order or WhatsApp delivery.
