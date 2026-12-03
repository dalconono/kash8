# Kash8 web app and Lovable handoff

Start a local preview from the repository root with Node 24:

```sh
KASH8_ALLOW_SIGNUP=1 node web/server.mjs
```

Open http://127.0.0.1:3000. Create a login, choose Personal or Company, and add the other workspace when needed. A fresh database contains no financial data. Use test details on the local preview. Use `node --test` for the repository tests.

## Dashboard flows

- Personal includes monthly spending, income, budget remaining, expense categories, bills, a cash buffer and a purchase check. The purchase check uses available cash, remaining bills, the configured buffer and the purchase amount.
- Company includes month-to-date cash in, cash out and net cash flow, expense categories, unpaid bills and unpaid invoices. Mark a bill paid or an invoice received to turn it into a cash entry in one operation. Transfer entries do not affect operating totals. The cash flow summary covers the records you enter.
- A login can have one Personal workspace and multiple named Company workspaces. Each workspace has its own currency and entries. All access is owner-scoped in the backend.
- Accounts reports readiness for bank linking. WhatsApp linking is available on HTTPS when the sender number and Twilio account auth token are configured. The app issues a five-minute code for the signed-in user, workspace and entered WhatsApp number. The signed sender webhook consumes the code only from that number. Both the dashboard and the chat offer disconnect.

## Lovable frontend

Use the reference web UI for functionality and rebuild the presentation in Lovable with Kash8 branding. The server can remain the backend if the final frontend and API are served on the same origin. Replace the reference files in `web/public` with a built frontend and update the server asset routes to serve its build output, or route the site's /api requests to the backend through a same-origin reverse proxy. The current backend uses a same-origin cookie and rejects cross-origin writes.

| API | Use |
| --- | --- |
| GET /api/config | Check if registration is open |
| POST /api/signup and /api/login | Send email and password |
| POST /api/logout | End the current session |
| GET /api/me | Get current identity, workspace list and WhatsApp availability |
| POST /api/workspaces | Send kind (personal or company), currency (GBP, EUR or USD) and company name if needed |
| GET /api/workspaces/:id | Read the workspace dashboard and latest 100 entries |
| POST /api/workspaces/:id/settings | Set budget and reserve |
| POST /api/workspaces/:id/entries | Send kind, name, category, amount and day (YYYY-MM-DD) |
| PATCH /api/workspaces/:id/entries/:entryId | Mark a bill or invoice settled using settledOn (YYYY-MM-DD) |
| DELETE /api/workspaces/:id/entries/:entryId | Remove an entry in the selected workspace |
| POST /api/workspaces/:id/purchase | Send cash, bills and price for a Personal purchase check |
| POST /api/workspaces/:id/whatsapp | Send phone (international digits only) to get a short-lived click-to-chat pairing URL |
| DELETE /api/whatsapp | Disconnect the linked sender and invalidate pending codes |
| POST /webhooks/twilio | Handle signature-verified WhatsApp inbound messages |

All monetary API values are integer minor units. Use the server's session checks for authorization. Keep access tokens and service secrets off the frontend.

## Before handling real bank or customer data

The web app currently uses manual records. Its SQLite file is local and access-restricted when run via the CLI, but the app does not itself encrypt the database. The sign-in is password-based and does not verify email ownership or implement MFA or account recovery. Keep registration closed on any internet-facing deployment until those controls, managed encryption and backups, observability, abuse controls and privacy processes are in place. The process listens on loopback for use behind an HTTPS proxy.

The prior TrueLayer bank pilot is a separate service. For bank linking, connect a supported provider sandbox to this app, bind consent and token storage to the signed-in owner and workspace, and test revocation and reconnection before using live credentials. Business bank access also requires provider support and verification that the user can authorise access for that company.

## Kash8 WhatsApp sender

Register a dedicated WhatsApp sender using Twilio Self Sign-up and the Kash8 Meta Business Account. Submit the Kash8 display name and upload the Kash8 mark as a square PNG or JPG at least 640 px on each edge. Configure the sender's incoming-message webhook as POST to the exact public HTTPS `/webhooks/twilio` URL, with no query string. Set `KASH8_WEB_ORIGIN` to that URL's origin, `KASH8_WHATSAPP_NUMBER` to the sender's international digits and `TWILIO_AUTH_TOKEN` in the host's secret store. Route the webhook to this Node service. Keep the separate Twilio Sandbox worker for sample-data testing.

Confirm the registered number and display name in WhatsApp using a phone that has not saved the new number. Verify linking, changing workspaces by pairing from the selected dashboard, reconnecting and disconnecting. The webhook currently returns secure dashboard links and does not send financial answers. Before enabling private answers, confirm platform permission, deploy MFA and implement the answer and saved insight flows. Do not put bank credentials, access tokens or transaction details in WhatsApp.

## SMS-first setup

Set `KASH8_SMS_NUMBER` to a dedicated two-way SMS-capable number in international digits, leave `KASH8_WHATSAPP_NUMBER` unset, and set `TWILIO_AUTH_TOKEN` and the HTTPS `KASH8_WEB_ORIGIN`. Point the number's inbound messaging webhook at the same `POST /webhooks/twilio` URL. The SMS mode uses separate pairing and link records from WhatsApp. The dashboard displays the short-lived pairing message and opens the phone's Messages app. Paste the message and send it from the number entered on the dashboard. The inbound handler checks both the sender and destination number and only returns sign-in links or status, without private financial data.

## Sendblue iMessage pilot

Verify your contact on the shared number, then use Developer API → Playground to verify outbound delivery to yourself. For automatic replies, use the existing HTTPS Node deployment and configure `SENDBLUE_API_KEY`, `SENDBLUE_API_SECRET`, `SENDBLUE_WEBHOOK_SECRET` (at least 32 random characters), `SENDBLUE_NUMBER` (the verified shared line), and `SENDBLUE_TESTER` (your verified mobile), both numbers in E.164. Keep the API credentials and webhook secret in the host's secret settings.

In Sendblue Webhooks, register a receive webhook for the line at the deployment's `/webhooks/sendblue` endpoint with the matching secret. Text **DINNER**, **LEASE** or **REVIEW** from the verified phone. The backend replies with labelled sample data only. It ignores other senders, other receiving lines, groups, non-iMessage messages and duplicate events. Check **Webhook Deliveries** after the test. A failed or ambiguous outbound attempt is not retried automatically; correct the configuration and send a new text. The inbound text is not persisted by this handler. This pilot does not link a chat to a web account, access bank data or enable a branded sender profile.

### Account-linked iMessage and Ask Kash8

The full web service can use Sendblue as its selected iMessage channel when the Sendblue test settings are supplied and the Twilio sender variables are omitted. The standalone Render pilot still uses sample answers. On the website, enter a preferred name or company name at creation, or edit it in Settings. To link a workspace, select it, choose **Link iMessage**, enter the verified tester number, then send the displayed one-time code in Messages. Relink from another workspace to switch. Disconnect in the website or text STOP. This mode is limited to the configured verified tester.

**Ask** on the dashboard uses the same deterministic answer engine as linked iMessage. It works with workspace records and labels their scope. The supported reporting windows are current month, last month and yesterday. The assistant asks for missing affordability inputs and distinguishes company cash movement from accounting profit. No general-purpose model, Tink connection, or verified bank balance is configured by this feature. Use synthetic records when testing over iMessage.
