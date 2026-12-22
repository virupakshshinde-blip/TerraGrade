// The daily flood check. GitHub Actions runs it (.github/workflows/flood-alerts.yml); setup is in docs/flood-alerts.md.
//   node scripts/flood-alerts.ts            check every field and send what is due
//   node scripts/flood-alerts.ts --test     send a test message to every receiver
//   node scripts/flood-alerts.ts --dry-run  check an example field and print the result; sends nothing, needs no secrets
// The repository is public and so are its logs: never print field names, places, addresses or phone numbers.
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import nodemailer from 'nodemailer';
import {
  checkField, emailFor, emptyState, fieldId, isDue, noteCheck, parseAlertList, whatsappBody, whatsappParams,
  type AlertState, type RiverCheck,
} from '../src/core/floodAlert.ts';
import { WARN_TEXT } from '../src/core/floodForecast.ts';

const env = (k: string) => (process.env[k] ?? '').trim();
const list = (s: string) => s.split(/[,\s]+/).filter(Boolean);
const LINK = 'https://virupakshshinde-blip.github.io/TerraGrade/';
const STATE = env('FLOOD_ALERT_STATE') || '.flood-alerts/state.bin';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Open-Meteo limits calls per minute, so wait a minute when it says so; also try again after a dropped connection. */
async function patient(url: string): Promise<Response> {
  for (let go = 1; ; go++) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(90_000) });
      if ((r.status !== 429 && r.status < 500) || go === 3) return r;
      await sleep(r.status === 429 ? 61_000 : 5_000);
    } catch (e) {
      if (go === 3) throw e;
      await sleep(5_000);
    }
  }
}

// ---------- receivers ----------

interface Receiver { id: string; label: string; send(due: RiverCheck[]): Promise<void>; test(): Promise<void> }

function receivers(): Receiver[] {
  const out: Receiver[] = [];
  const user = env('ALERT_EMAIL_USER'), pass = env('ALERT_EMAIL_PASSWORD'), to = list(env('ALERT_EMAIL_TO') || user);
  if (user && pass) {
    const mail = nodemailer.createTransport({ host: env('ALERT_SMTP_HOST') || 'smtp.gmail.com', port: 465, secure: true, auth: { user, pass } });
    const post = async (subject: string, text: string) => {
      try { await mail.sendMail({ from: { name: 'TerraGrade flood alerts', address: user }, to, subject, text }); } catch (e) {
        const { code, responseCode } = e as { code?: string; responseCode?: number };
        throw new Error(`email was refused (${[code, responseCode].filter(Boolean).join(' ') || 'no reason given'})`); // the server's own words can hold addresses
      }
    };
    out.push({
      id: 'email', label: 'email',
      send: (due) => { const m = emailFor(due, LINK); return post(m.subject, m.text); },
      test: () => post('Test: TerraGrade flood alerts are set up', `This is a test. Flood alerts for your saved fields will come to this address.\n\n${LINK}\n`),
    });
  }
  const token = env('WHATSAPP_TOKEN'), phoneId = env('WHATSAPP_PHONE_ID');
  if (token && phoneId) {
    const url = `https://graph.facebook.com/${env('WHATSAPP_API_VERSION') || 'v24.0'}/${phoneId}/messages`;
    const post = async (number: string, params: string[]) => {
      const r = await fetch(url, {
        method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(30_000),
        body: JSON.stringify(whatsappBody(number, env('WHATSAPP_TEMPLATE') || 'flood_alert', env('WHATSAPP_LANGUAGE') || 'en', params)),
      });
      if (r.ok) return;
      const code = ((await r.json().catch(() => null)) as { error?: { code?: number } } | null)?.error?.code;
      throw new Error(`WhatsApp was refused (status ${r.status}${code ? `, Meta error ${code}` : ''})`);
    };
    // numbers are often written with spaces inside, so only commas and new lines separate them
    env('WHATSAPP_TO').split(/[,;\n]/).map((n) => n.replace(/\D/g, '')).filter(Boolean).forEach((number, k) => out.push({
      id: `whatsapp:${number}`, label: `WhatsApp number ${k + 1}`,
      send: async (due) => { for (const c of due) await post(number, whatsappParams(c)); },
      test: () => post(number, ['TEST MESSAGE, no flood', 'only a test', '0', 'no date']),
    }));
  }
  return out;
}

// ---------- memory between runs ----------
// Kept in the Actions cache, which other people's pull requests can read: encrypted with a key made from the mail or WhatsApp secret.

const stateKey = () => createHash('sha256').update(`terragrade-flood-alerts|${env('ALERT_EMAIL_PASSWORD') || env('WHATSAPP_TOKEN')}`).digest();

function readState(): AlertState {
  if (!existsSync(STATE)) return emptyState();
  try {
    const b = readFileSync(STATE);
    const d = createDecipheriv('aes-256-gcm', stateKey(), b.subarray(0, 12));
    d.setAuthTag(b.subarray(12, 28));
    return JSON.parse(Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8')) as AlertState;
  } catch {
    console.log('Could not read what was sent before (a secret changed?). Starting fresh, so a current alert may be sent again.');
    return emptyState();
  }
}

function writeState(s: AlertState) {
  const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', stateKey(), iv);
  const body = Buffer.concat([c.update(JSON.stringify(s), 'utf8'), c.final()]);
  mkdirSync(dirname(STATE), { recursive: true });
  writeFileSync(STATE, Buffer.concat([iv, c.getAuthTag(), body]));
}

// ---------- runs ----------

async function dryRun(today: string) {
  // Moonak, Punjab, beside the Ghaggar: a public example, not anyone's saved field
  const c = await checkField({ name: 'Example field', lat: 29.83, lon: 75.88 }, {}, today, patient);
  console.log(`Example field: ${WARN_TEXT[c.warn]}. Highest forecast ${c.peak.q.toFixed(1)} m³/s on ${c.peak.date}.`);
  console.log(`2-year ${c.levels.q2.toFixed(1)}, 5-year ${c.levels.q5.toFixed(1)}, 20-year ${c.levels.q20.toFixed(1)} m³/s from ${c.levels.years} years.`);
}

/** Returns how many things went wrong. */
async function daily(today: string, to: Receiver[]): Promise<number> {
  const fields = parseAlertList(env('FLOOD_ALERT_FIELDS'));
  const old = readState(), next: AlertState = { fields: {}, levels: old.levels };
  const checks: RiverCheck[] = [];
  let bad = 0;
  for (const [k, field] of fields.entries()) {
    const id = fieldId(field);
    try {
      const c = await checkField(field, next.levels, today, patient);
      next.fields[id] = noteCheck(old.fields[id], c.warn, today);
      checks.push(c);
      console.log(`Field ${k + 1} of ${fields.length}: ${WARN_TEXT[c.warn]}`);
    } catch (e) {
      bad++;
      if (old.fields[id]) next.fields[id] = old.fields[id]; // not checked: remember what was sent
      console.log(`::error::Field ${k + 1} of ${fields.length} could not be checked: ${(e as Error).message}`);
    }
  }
  for (const r of to) {
    const due = checks.filter((c) => isDue(next.fields[fieldId(c.field)], r.id, c.warn));
    if (!due.length) { console.log(`${r.label}: nothing new to send`); continue; }
    try {
      await r.send(due);
      for (const c of due) next.fields[fieldId(c.field)].sent[r.id] = c.warn;
      console.log(`${r.label}: alert sent for ${due.length} field${due.length === 1 ? '' : 's'}`);
    } catch (e) { bad++; console.log(`::error::${r.label}: ${(e as Error).message}. It will be tried again on the next run.`); }
  }
  writeState(next);
  return bad;
}

const today = new Date().toISOString().slice(0, 10);
if (process.argv.includes('--dry-run')) await dryRun(today);
else {
  const to = receivers();
  if (!env('FLOOD_ALERT_FIELDS') && !to.length) console.log('::notice::Flood alerts are not set up yet. See docs/flood-alerts.md.');
  else if (!to.length) throw new Error('no email or WhatsApp receiver is set. See docs/flood-alerts.md.');
  else if (process.argv.includes('--test')) {
    for (const r of to) {
      try { await r.test(); console.log(`${r.label}: test sent`); } catch (e) { process.exitCode = 1; console.log(`::error::${r.label}: ${(e as Error).message}`); }
    }
  } else if (await daily(today, to)) process.exitCode = 1; // a failed run makes GitHub email the repository owner
}
