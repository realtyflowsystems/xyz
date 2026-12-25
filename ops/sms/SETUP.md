# RFS SMS opt-in/opt-out setup

## 1. Database (on rfs-pi)
    docker exec -i <postgres-container> psql -U <user> -d <db> < schema.sql

## 2. Import both workflows in n8n
- Import `n8n-sms-inbound.json` and `n8n-sms-consent-capture.json`.
- Replace `CHANGE-ME-TO-A-LONG-RANDOM-STRING` in both webhook paths
  (`openssl rand -hex 24`). The secret path is the only auth on these URLs.
- Attach your Postgres credential to each Postgres node.
- Activate both.

## 3. Telnyx
Mission Control > Messaging profile RFS-Business-SMS > Inbound webhook URL:
`https://<your-public-n8n-host>/webhook/telnyx-sms-<secret>`
n8n on the Pi needs a public HTTPS URL. Free options: Cloudflare Tunnel or ngrok.
Leave Telnyx's built-in STOP/HELP auto-replies ON. The workflow only records them.

## 4. Booking form
POST JSON to `https://<host>/webhook/rfs-sms-consent-<secret>` on submit:

    { "phone": "617-555-0100", "sms_consent": true,
      "consent_text": "<exact text shown next to the checkbox>",
      "source": "booking-form" }

Checkbox must be unchecked by default, separate from the submit button, and not
required to book. Text beside it:

    I agree to receive text messages from RealtyFlow Systems about my booking
    (confirmations and reminders). Message frequency may vary. Message and data
    rates may apply. Reply STOP to opt out, HELP for help. We will not share
    mobile information with third parties for promotional or marketing purposes.
    Privacy Policy and Terms: <links>

Link a privacy policy and terms page that carry the same no-sharing language.

## 5. Gate every outbound send
First node before any Telnyx send: Postgres, Execute Query
`SELECT sms_can_send($1) AS ok;` with Query Replacement `={{ [$json.phone] }}`,
then an IF on `ok`. True = send. False = skip.

## 6. Sample messages for the 10DLC campaign
1. RealtyFlow Systems: Your strategy call is confirmed for Thu Dec 18 at 2:00 PM ET. Reply STOP to opt out, HELP for help.
2. RealtyFlow Systems: Reminder, your call starts in 1 hour. Reply STOP to opt out.
