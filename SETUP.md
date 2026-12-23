# PK: setting it up on Railway

PK is a power dialer and CRM for one person. It starts empty: no clients, no keys, no password. Leads come in from a spreadsheet, and calls and texts go through your own Twilio account.

## On Railway
1. Make a **new project** from this GitHub repository (keep the repository private).
2. Add a **volume** and mount it at `/data`. Do not skip this: without it, everything is lost at the next update.
3. Add one variable named `SETUP_CODE`. Make up any word or phrase, 6 letters or more.
4. Under Settings, Networking, **generate a domain**. Keep it to one replica.
5. Open the domain. The setup page asks for the setup code, then your name, company, licensed states and a password. Twilio and Claude can be added there or later.
6. In PK, open **Settings**. The **Connections** card at the top is where Twilio and Claude are connected or changed. The Claude key is optional; it is for the AI features. (In practice mode, `DEMO=1`, these buttons are off.)

Use Twilio and Claude accounts that belong to the person using PK. Never put keys in this repository or send them in a message.

## Practice mode
Add a variable `DEMO` set to `1`. PK opens with made-up clients, and no real calls or texts go out. The password is `demo`, so anyone with the link can get in: never put real clients in it. Nothing is saved. Remove the variable to go live.

## Twilio
- Upgrade from the trial account before calling clients.
- On PK's **Numbers** page, buy a local number or press **Refresh from Twilio**, then tick it. PK then points that number's calls and texts at itself.
- **Texting needs A2P 10DLC registration.** US phone companies block texts from local numbers until the business is registered in Twilio (Messaging, Regulatory compliance). It takes days to weeks, so start early. Until then PK shows "not registered for texting yet (30034)" on each blocked text.
- If you add the numbers to a Twilio Messaging Service, set its incoming messages to "Defer to sender's webhook", or replies will not reach PK.
- A number you prove from another service can call but cannot text.

## Bringing in leads
Clients, **Add a spreadsheet**. Any CRM's Excel (.xlsx) or CSV export works. PK guesses what each column is and you can correct it before anything is added. People marked do not call go on the do not call list. Social Security, bank and card numbers are never kept.

## If the password is forgotten
Add a variable named `APP_PASSWORD` (10 letters or more). It takes over from the old one.

## Good to know
- AI calls, AI texting, missed-call answering and recorded voicemails all start off.
- Anyone who texts STOP, presses 9, or asks not to be called goes on do not call for calls and texts.
- PK does **not** check the National Do Not Call Registry.
- "Today" is Eastern time unless you add a variable `TZ`, for example `America/Phoenix`.
- Connections can be changed later under Settings, Connections.
