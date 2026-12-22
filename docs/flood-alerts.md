# Daily flood alerts

Every morning (about 6:50 India time) a GitHub Actions job reads the Flood tab's river forecast (GloFAS, 30 days) for
the fields you pick. When the river near a field is forecast to pass its 2-year flood, it sends an email, a WhatsApp
message, or both. It writes again only if the forecast gets worse (5-year, then 20-year flood), or if the river has been
back under its 2-year flood for 3 days and then rises again.

Nothing is sent until you add the secrets below. Add them at **Settings > Secrets and variables > Actions > New repository
secret**. This repository is public, so never put your field list, addresses or phone numbers in a file: secrets stay hidden.

## 1. The fields

In TerraGrade, save your fields, open **Flood > 5. Daily alerts**, tick the ones you want and press **Copy field list**.
Paste it as the secret `FLOOD_ALERT_FIELDS`. Copy it again after you add or remove a field: fields are saved only in your
browser, so the job can't see changes by itself.

## 2. Email

| Secret | What to put in |
|---|---|
| `ALERT_EMAIL_USER` | The Gmail address that sends the alerts |
| `ALERT_EMAIL_PASSWORD` | An [app password](https://myaccount.google.com/apppasswords) for that address, not its normal password. The account needs 2-Step Verification |
| `ALERT_EMAIL_TO` | Who gets the alerts, separated by commas. Leave it out to send to the same Gmail address |

For another mail provider, add its SMTP server as the variable `ALERT_SMTP_HOST` (port 465).

## 3. WhatsApp (optional, takes longer)

This uses Meta's own WhatsApp Cloud API. You need a Meta developer account and an approved message template, and Meta may
charge for messages.

1. At [developers.facebook.com](https://developers.facebook.com/apps) make a Business app and add WhatsApp. Its API setup
   page shows a test number and its phone number ID. A test number can only write to numbers you add there as recipients.
2. In WhatsApp Manager make a template named `flood_alert`, category Utility, language English (`en`), with this body:

   > Flood alert for {{1}}. The river nearby is forecast to be {{2}}, with a highest flow of {{3}} m³/s on {{4}}. This is a guide from the GloFAS river model, not an official warning. Follow CWC and IMD alerts.

3. Make a permanent token: Business settings > System users, with the `whatsapp_business_messaging` permission. The token
   on the API setup page stops working after a day.

| Secret | What to put in |
|---|---|
| `WHATSAPP_TOKEN` | The permanent token |
| `WHATSAPP_PHONE_ID` | The phone number ID (not the phone number) |
| `WHATSAPP_TO` | Numbers with country code, such as `+919812345678`, separated by commas |

If your template has another name or language, set the variables `WHATSAPP_TEMPLATE` and `WHATSAPP_LANGUAGE`.
`WHATSAPP_API_VERSION` changes the Graph API version (`v24.0`).

## 4. Try it

**Actions > Daily flood alerts > Run workflow**, tick **Send a test message**, and run it. Run it again without the tick to
check the rivers now.

## Good to know

- If a field can't be checked or a message is refused, the run is marked failed, GitHub emails you about it (with its default
  notification settings), and the next run tries again. The run's log says what went wrong.
- GitHub turns off scheduled jobs in a public repository after 60 days with no activity in it. Turn it back on from the
  Actions tab. Look at this before each monsoon.
- GitHub can start scheduled jobs late when it is busy.
- What was already sent is kept encrypted in the Actions cache. If that is lost, or you change the email password, a current
  alert can come a second time.
- GloFAS has a 5 km grid. Small streams, canals and dam releases are not in it. Open-Meteo is free for non-commercial use.
  This is a guide, not an official warning: follow CWC and IMD alerts.
