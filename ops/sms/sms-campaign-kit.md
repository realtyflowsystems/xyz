# RFS SMS campaign kit

Source: https://claude.ai/artifact/9PQ6sH23a77hSghqxaRFQP (Dec 16, 2026). Copy of the live doc.

## Checklist

Goal: get SMS live on the Sole Proprietor brand now, then move to a standard brand once the EIN is issued.

- [ ] Finish identity verification on the brand in Mission Control (Messaging > 10DLC > Brands). Resend the code if it expired.
- [ ] Add the SMS sections below to the Privacy Policy and Terms pages on the site
- [ ] Add the SMS consent checkbox to the booking form
- [ ] Submit one Sole Proprietor campaign with the fields below and assign the business number
- [ ] Build the n8n opt-in/opt-out workflow while the campaign is in review (files in this folder)
- [x] Send the ticket reply to Telnyx
- [ ] When the EIN comes in, register the standard brand under the exact name on the IRS letter, then move the number

## Campaign registration fields

Every message starts with "RealtyFlow Systems:" so the recipient knows who it's from.

**Campaign description**

RealtyFlow Systems sends text messages to real estate agents who book a consultation through our website booking form. Messages confirm the booking, send a reminder before the call, share a reschedule link and follow up after the call. We only text people who check the SMS consent box on the form. Anyone can reply STOP to opt out or HELP for help at any time.

**Message flow / call to action**

Contacts opt in on our booking form at [booking page URL]. The form has an optional, unchecked checkbox that reads: "I agree to receive text messages from RealtyFlow Systems about my booking and follow-up at the number provided. Msg frequency varies. Msg & data rates may apply. Reply HELP for help, STOP to opt out. Consent is not a condition of booking." Links to our Privacy Policy and Terms sit next to the checkbox. Booking works without checking it. After the form is submitted with the box checked, we send one confirmation text.

**Sample messages**

1. RealtyFlow Systems: Hi {first name}, your call with Erics is booked for {day} at {time}. Need to move it? {link} Reply STOP to opt out.
2. RealtyFlow Systems: Reminder, your call with Erics is tomorrow at {time}. Reschedule here if needed: {link} Reply STOP to opt out.
3. RealtyFlow Systems: Thanks for the call today, {first name}. Here's the recap and next steps: {link} Reply STOP to opt out.

**Keywords and auto-replies**

| Type | Keywords | Reply |
|---|---|---|
| Opt-in | START, YES, UNSTOP | RealtyFlow Systems: You're signed up for texts about your booking and follow-up. Msg frequency varies. Msg & data rates may apply. Reply HELP for help, STOP to opt out. |
| Opt-out | STOP, STOPALL, END, CANCEL, UNSUBSCRIBE, QUIT | RealtyFlow Systems: You've been unsubscribed and won't get any more texts. Reply START to opt back in. |
| Help | HELP, INFO | RealtyFlow Systems: For help email erics@realtyflowsystems.com or call (617) 501-1920. Msg & data rates may apply. Reply STOP to opt out. |

**Campaign attributes**

- Embedded links: Yes
- Embedded phone numbers: No
- Age-gated content: No
- Direct lending or loans: No

Open question: confirm the booking page URL and whether links will use the full domain. Shortened links from public shorteners (bit.ly and similar) often get filtered, so use your own domain.

## Booking form SMS consent

Put this checkbox right under the phone number field. The wording has to match the message flow text in the campaign exactly.

> ☐ I agree to receive text messages from RealtyFlow Systems about my booking and follow-up at the number provided. Msg frequency varies. Msg & data rates may apply. Reply HELP for help, STOP to opt out. Consent is not a condition of booking. [Privacy Policy] | [Terms]

Rules:
- Unchecked by default, and not required to submit
- Privacy Policy and Terms links open the live pages, not a PDF
- Save the consent with each lead: phone, checkbox value, timestamp, form URL and the exact checkbox text
- If the box is not checked, the lead goes in with SMS off and n8n never texts them

## Privacy Policy SMS section

Add as its own heading. Keep the no-sharing line word for word.

**Text Messaging (SMS)**

If you check the SMS consent box on our booking form, we collect your mobile number and a record of your consent. We use your number only to send texts about your booking and follow-up with RealtyFlow Systems.

No mobile information will be shared with third parties or affiliates for marketing or promotional purposes. Text messaging originator opt-in data and consent will not be shared with any third parties.

We may share your number with the service providers that deliver our texts, only so the messages can be sent. You can opt out at any time by replying STOP. For help, reply HELP or email erics@realtyflowsystems.com.

## Terms SMS section

**SMS Terms**

1. Program: RealtyFlow Systems sends text messages about bookings made through our website, including confirmations, reminders, reschedule links and follow-up after your call.
2. Consent: You only get texts if you check the SMS consent box on our booking form. Consent is not a condition of booking.
3. Frequency: Message frequency varies based on your booking.
4. Cost: Message and data rates may apply.
5. Opt out: Reply STOP at any time to stop all texts. You'll get one final message confirming you're unsubscribed. Reply START to opt back in.
6. Help: Reply HELP, email erics@realtyflowsystems.com or call (617) 501-1920.
7. Carriers are not liable for delayed or undelivered messages.
8. Privacy: See our Privacy Policy for how we handle your information.
