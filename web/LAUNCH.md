# Kash8 launch checklist

| Work | Current state | Completion check |
| --- | --- | --- |
| Website functions | Personal and company workspaces, transactions, bills, invoices, purchase check, Ask and saved insights run locally | Exercise with the hosted pilot and connect the eventual website design to these flows |
| Tink Demo Bank | One-time, read-only import implemented and tested with mocked provider responses | Run real Tink Link with the Console test app, import its records and check the figures in both the dashboard and Messages |
| iMessage replies | Linked workspaces, preferred names, company names, saving and disconnect tested locally | Verify on the hosted pilot using the verified test number |
| Sender branding | Public logo asset and Sendblue Name & Photo commands included | Publish on the assigned number and confirm the photo and name in a real iMessage thread |
| Hosting and security | Closed signup by default, scoped sessions, signed webhooks and a health endpoint | Configure persistent encrypted storage and backups, verify recovery, enable operational MFA, and verify end-user MFA and data-handling controls before public signup |
| Live bank access | Awaiting provider onboarding | Confirm permitted countries and account types, implement and verify ongoing consent, sync and disconnect using approved live access |

## Host the test workspace

Keep the existing standalone Render pilot running while setting up a separate web service for the linked workspace. Use Node 24, build command `node --test`, start command `node web/server.mjs` and health check `/healthz`. Set `KASH8_WEB_ORIGIN` to the new HTTPS origin, `KASH8_WEB_HOST=0.0.0.0` and `KASH8_WEB_DB` to a file on persistent storage. Keep demo and live deployments on separate databases. Keep `KASH8_ALLOW_SIGNUP` unset. Set `KASH8_PILOT_EMAIL` to the tester’s sign-in email and `KASH8_PILOT_CODE` to the output of `openssl rand -hex 32`. On the sign-in page, select **Use pilot invitation** and enter that email, a new password and the code. The invitation can create only that account. After creating the account, remove both invitation settings from Render.

## Tink Demo Bank

1. In Tink Console, select the test app and configure Transactions and a redirect URL of `https://<web-service-host>/tink/return`.
2. Set `TINK_DEMO_LINK` to the test app's Transactions Link URL, pinned to the market's Demo Bank provider using `input_provider`. Confirm this exact URL and its callback support for `state` in Console. Store `TINK_CLIENT_SECRET` in the host's environment settings.
3. From the desired Kash8 workspace, open **Accounts → Connect Tink Demo Bank**. Use the test credentials listed in **Demo Bank** for the same market.
4. Confirm the recorded transactions and Ask totals. Try switching workspace, replaying the return URL, and removing demo records. Import covers booked transactions in the selected currency. It does not label transfers or classify provider transactions into spending categories, and it does not retrieve live balances or sync in the background. Keep imported records in the test deployment.

## Connect and brand Messages

1. Configure the web service with the Sendblue API key, API secret, signing secret, line number and verified test phone using `SENDBLUE_API_KEY`, `SENDBLUE_API_SECRET`, `SENDBLUE_WEBHOOK_SECRET`, `SENDBLUE_NUMBER` and `SENDBLUE_TESTER`.
2. Verify that the web service responds before routing inbound messages to `https://<web-service-host>/webhooks/sendblue`. Switch the existing inbound webhook over when ready so one incoming text reaches one service.
3. Link the test phone from Kash8. Test spending, company cash movement, SAVE and STOP in Messages. Confirm unlinked phones cannot access workspace details.
4. With the same server environment, run `node messaging/sendblue-brand.mjs publish`, then `node messaging/sendblue-brand.mjs status`. When `publishRecordPresent` is true and the line has sent an iMessage to the verified phone, run `node messaging/sendblue-brand.mjs share-test` and check the thread. The handset controls how it presents the shared profile. Plain SMS has no iMessage Name & Photo feature. Verify that your Sendblue number supports the profile API before launch.

- [Tink Transactions web flow](https://docs.tink.com/entries/articles/setup-and-integrate-transactions)
- [Sendblue Name & Photo Sharing](https://docs.sendblue.com/api-v2/contact-sharing/)
