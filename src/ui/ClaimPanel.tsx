// Flood claim pack: 72-hour countdown, guided photos with place and time, details, and one PDF to keep with the insurance claim.
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Pt } from '../core/grid';
import {
  Claim, ClaimPhoto, clock, daysUnder, dropClaim, HELPLINE, listClaims, localStamp, metresOff, MIN_DAYS, newClaim, PhotoKind, photoProblem, PHOTO_KINDS, putClaim,
  readExif, SatDate, steps, waterDates,
} from '../core/claim';

const MAX_PHOTOS = 24, MAX_SIDE = 1600;

/** Shrink to a size that prints well and fits many in one PDF. */
async function shrink(f: File): Promise<{ jpeg: Uint8Array; w: number; h: number }> {
  const bmp = await createImageBitmap(f, { imageOrientation: 'from-image' });
  const s = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height)), w = Math.round(bmp.width * s), h = Math.round(bmp.height * s);
  const cv = document.createElement('canvas');
  cv.width = w; cv.height = h;
  cv.getContext('2d')!.drawImage(bmp, 0, 0, w, h);
  bmp.close();
  const blob = await new Promise<Blob | null>((ok) => cv.toBlob(ok, 'image/jpeg', 0.82));
  if (!blob) throw new Error('the picture could not be read');
  return { jpeg: new Uint8Array(await blob.arrayBuffer()), w, h };
}

const herePosition = () => new Promise<GeolocationPosition | null>((ok) => {
  if (!navigator.geolocation) return ok(null);
  navigator.geolocation.getCurrentPosition(ok, () => ok(null), { enableHighAccuracy: true, maximumAge: 30000, timeout: 20000 });
});

export function useClaims(fieldName: string, boundary: Pt[] | null) {
  const [claims, setClaims] = useState<Claim[]>([]);
  const [openId, setOpenId] = useState('');
  const [note, setNote] = useState('');
  const [adding, setAdding] = useState(false);
  const latest = useRef<Claim[]>([]);
  latest.current = claims;
  useEffect(() => { listClaims().then(setClaims, () => setNote('This browser cannot store claims (private window?). Make the PDF before you close the page.')); }, []);
  const claim = claims.find((c) => c.id === openId) ?? null;

  function store(c: Claim) {
    const next = [c, ...latest.current.filter((q) => q.id !== c.id)];
    latest.current = next; setClaims(next);
    putClaim(c).catch(() => setNote('Could not save on this device (storage full?). Make the PDF before you close the page.'));
  }
  const change = (id: string, p: Partial<Claim> | ((c: Claim) => Partial<Claim>)) => {
    const c = latest.current.find((q) => q.id === id);
    if (c) store({ ...c, ...(typeof p === 'function' ? p(c) : p), updatedAt: new Date().toISOString() });
  };
  function start() {
    if (!boundary) return;
    const c = newClaim(fieldName || 'My field', boundary, crypto.randomUUID?.() ?? String(Date.now()), new Date());
    store(c); setOpenId(c.id); setNote('');
  }
  function remove(id: string) {
    setClaims(latest.current.filter((c) => c.id !== id)); setOpenId('');
    dropClaim(id).catch(() => setNote('Could not delete the claim.'));
  }
  /** `live`: taken with the camera just now, so the phone's own position can stand in for a missing one. */
  async function addPhotos(id: string, kind: PhotoKind, files: File[], live: boolean) {
    setAdding(true); setNote('');
    const bad: string[] = [];
    for (const f of files) {
      if ((latest.current.find((c) => c.id === id)?.photos.length ?? 0) >= MAX_PHOTOS) { setNote(`${MAX_PHOTOS} photos is the most one pack holds.`); break; }
      try {
        const ex = readExif(await f.slice(0, 512 * 1024).arrayBuffer());
        // on a computer the camera button opens a file chooser: an older file must not get today's place and time
        const fresh = live && Math.abs(Date.now() - f.lastModified) < 3 * 60e3;
        const [pic, pos] = await Promise.all([shrink(f), fresh && ex.lat == null ? herePosition() : null]);
        const p: ClaimPhoto = {
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, kind, ...pic,
          lat: ex.lat ?? pos?.coords.latitude ?? null, lon: ex.lon ?? pos?.coords.longitude ?? null, acc: ex.lat == null && pos ? Math.round(pos.coords.accuracy) : null,
          placeFrom: ex.lat != null ? 'photo' : pos ? 'phone' : '',
          at: ex.at || (fresh ? localStamp(new Date(f.lastModified)) : ''), timeFrom: ex.at ? 'photo' : fresh ? 'phone' : '',
        };
        change(id, (c) => ({ photos: [...c.photos, p] }));
      } catch { bad.push(f.name); }
    }
    if (bad.length) setNote(`Could not read ${bad.join(', ')}. Use JPEG or PNG photos.`);
    setAdding(false);
  }
  return { claims, claim, setOpenId, start, change, remove, addPhotos, adding, note };
}
export type ClaimState = ReturnType<typeof useClaims>;

const when = (d: Date) => d.toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true });
const day = (d: string) => new Date(`${d}T00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });

function Countdown({ since, reported, now }: { since: string; reported: boolean; now: Date }) {
  const c = clock(since, now);
  if (reported) return <div className="ff-warn w-none" role="status"><b aria-hidden>✓</b><span>Reported. Keep the docket number and be there for the survey.</span></div>;
  if (!c) return null;
  if (c.state === 'future') return <p className="small warn-text">That time is in the future. Check the date.</p>;
  const h = Math.floor(c.hoursLeft), text = h >= 48 ? `${Math.floor(h / 24)} days ${h % 24} hours` : h >= 1 ? `${h} hour${h === 1 ? '' : 's'}` : `${Math.max(1, Math.round(c.hoursLeft * 60))} minutes`;
  return c.state === 'late'
    ? <div className="ff-warn w-q20" role="status"><b aria-hidden>!</b><span>The 72 hours ended {when(c.deadline)}. Call {HELPLINE} now and ask what you can still do.</span></div>
    : <div className={`ff-warn ${c.state === 'soon' ? 'w-q5' : 'w-q2'}`} role="status"><b aria-hidden>!</b><span>{text} left to report. Do it by {when(c.deadline)}.</span></div>;
}

function Thumb({ p, c, n, onKind, onDrop }: { p: ClaimPhoto; c: Claim; n: number; onKind: (k: PhotoKind) => void; onDrop: () => void }) {
  const [url, setUrl] = useState('');
  useEffect(() => { const u = URL.createObjectURL(new Blob([p.jpeg as BlobPart], { type: 'image/jpeg' })); setUrl(u); return () => URL.revokeObjectURL(u); }, [p.jpeg]);
  const bad = photoProblem(p, c), off = p.lat != null && p.lon != null ? metresOff(p.lon, p.lat, c.boundary) : NaN;
  return (
    <div className="cl-photo">
      {url && <img src={url} alt={`Photo ${n}`} />}
      <div className="cl-meta small">
        <div className="row-sb"><b>{n}.</b><select aria-label={`Photo ${n} shows`} value={p.kind} onChange={(e) => onKind(e.target.value as PhotoKind)}>{PHOTO_KINDS.map((k) => <option key={k.kind} value={k.kind}>{k.name}</option>)}</select><button className="link" aria-label={`Remove photo ${n}`} onClick={onDrop}>Remove</button></div>
        {p.at && <div className="muted">{when(new Date(p.at))}</div>}
        {!bad && p.lat != null && <div className="muted">{off > 0 ? `${Math.round(off)} m from the field` : 'In the field'}{p.acc != null ? ` (±${p.acc} m)` : ''}</div>}
        {bad && <div className="warn-text">{bad}</div>}
      </div>
    </div>
  );
}

export function ClaimPanel({ cs, canStart, sat, busy, onPdf }: { cs: ClaimState; canStart: boolean; sat: SatDate[]; busy: boolean; onPdf: () => void }) {
  const [now, setNow] = useState(() => new Date());
  const [kind, setKind] = useState<PhotoKind>('crop');
  const [sure, setSure] = useState(false);
  const c = cs.claim, open = !!c;
  useEffect(() => { if (!open) return; setNow(new Date()); const t = setInterval(() => setNow(new Date()), 30000); return () => clearInterval(t); }, [open]);
  useEffect(() => setSure(false), [c?.id]);
  const seen = useMemo(() => (c ? waterDates(sat, c.since, c.until) : null), [c, sat]);
  const K = PHOTO_KINDS.find((k) => k.kind === kind)!;
  if (!c) return (
    <div className="ff">
      <div className="flood-step"><b>Insurance claim pack (India)</b><button className="info" title="For PMFBY crop insurance. Counts down the 72 hours, collects photos with place and time, and makes one PDF. You still report the loss in the official Crop Insurance App.">i</button></div>
      <p className="small muted">Field flooded and insured under PMFBY? Collect the proof here, then report it in the official Crop Insurance App within 72 hours.</p>
      <button className="blue" disabled={!canStart} onClick={cs.start}>Start a claim pack</button>
      {cs.claims.map((q) => <button key={q.id} className="cr-patch" onClick={() => cs.setOpenId(q.id)}><b>{q.field}</b><span className="small muted">{q.since ? day(q.since.slice(0, 10)) : 'no date yet'} · {q.photos.length} photo{q.photos.length === 1 ? '' : 's'}</span></button>)}
      {cs.note && <p className="small warn-text">{cs.note}</p>}
    </div>
  );
  const set = (p: Partial<Claim>) => cs.change(c.id, p);
  const field = (k: 'field' | 'farmer' | 'village' | 'survey' | 'policy' | 'crop' | 'docket', label: string, hint = '') => (
    <label className="cl-row"><span>{label}</span><input value={c[k]} placeholder={hint} maxLength={120} autoComplete="off" onChange={(e) => set({ [k]: e.target.value })} /></label>
  );
  const pick = (live: boolean) => async (e: React.ChangeEvent<HTMLInputElement>) => { const f = [...(e.target.files ?? [])]; e.target.value = ''; if (f.length) await cs.addPhotos(c.id, kind, f, live); };
  const d = daysUnder(c, now);
  return (
    <div className="ff claim">
      <div className="flood-step"><b>Claim pack: {c.field}</b><button className="link cl-back" onClick={() => cs.setOpenId('')}>Back</button></div>
      <Countdown since={c.since} reported={c.reported} now={now} />

      <label className="cl-row"><span>Water came in</span><input type="datetime-local" value={c.since} max={localStamp(now)} onChange={(e) => set({ since: e.target.value })} /></label>
      <label className="cl-row"><span>Water left</span><input type="date" value={c.until} min={c.since.slice(0, 10)} onChange={(e) => set({ until: e.target.value })} /></label>
      <label className="cl-row"><span>Cause</span><select value={c.cause} onChange={(e) => set({ cause: e.target.value as Claim['cause'] })}><option value="natural">Rain, river, cyclone, tide</option><option value="manmade">Dam release, broken bund, blocked drain</option></select></label>
      {Number.isFinite(d) && d < MIN_DAYS && <p className="small muted">The paddy procedure looks for at least {MIN_DAYS} days under water before a survey. Report within 72 hours anyway, and take a photo each day.</p>}

      <div className="flood-step"><b>Photos</b><button className="info" title="Photos stay on this phone. Take the same photos inside the official app too: it needs its own.">i</button></div>
      <div className="cl-kinds" role="group" aria-label="What the photo shows">{PHOTO_KINDS.filter((k) => k.kind !== 'letter' || c.cause === 'manmade').map((k) => (
        <button key={k.kind} className={kind === k.kind ? 'on' : ''} aria-pressed={kind === k.kind} onClick={() => setKind(k.kind)}>{c.photos.some((p) => p.kind === k.kind) ? '✓ ' : ''}{k.name}</button>))}</div>
      <p className="small muted">{K.hint}</p>
      <div className="row2 cl-add">
        <label className="tool-file cl-btn main">{cs.adding ? 'Adding…' : 'Take photo'}<input type="file" accept="image/*" capture="environment" aria-label="Take photo" disabled={cs.adding} onChange={pick(true)} /></label>
        <label className="tool-file cl-btn">From gallery<input type="file" accept="image/*" multiple aria-label="Photos from gallery" disabled={cs.adding} onChange={pick(false)} /></label>
      </div>
      {cs.note && <p className="small warn-text">{cs.note}</p>}
      {c.photos.map((p, k) => <Thumb key={p.id} p={p} c={c} n={k + 1} onKind={(v) => cs.change(c.id, (q) => ({ photos: q.photos.map((o) => (o.id === p.id ? { ...o, kind: v } : o)) }))} onDrop={() => cs.change(c.id, (q) => ({ photos: q.photos.filter((o) => o.id !== p.id) }))} />)}

      <div className="flood-step"><b>Details</b><button className="info" title="Kept on this device only. TerraGrade does not ask for Aadhaar or bank numbers; give those only in the official app or at your bank.">i</button></div>
      {field('field', 'Field name')}{field('farmer', 'Farmer')}{field('village', 'Village, district')}{field('survey', 'Survey / khasra no.')}{field('policy', 'Policy or application no.')}{field('crop', 'Crop')}
      <label className="cl-row"><span>Sown or planted</span><input type="date" value={c.sown} onChange={(e) => set({ sown: e.target.value })} /></label>
      <label className="cl-notes small">Notes<textarea rows={2} maxLength={600} value={c.notes} onChange={(e) => set({ notes: e.target.value })} /></label>

      <div className="flood-step"><b>Satellite</b></div>
      {seen && (seen.wet.length || seen.dry.length)
        ? <p className="small">{seen.wet.length ? `Water on the field on ${seen.wet.length} clear date${seen.wet.length > 1 ? 's' : ''}: ${seen.wet.slice(0, 6).map((r) => day(r.date)).join(', ')}${seen.wet.length > 6 ? '…' : ''}.` : 'No clear picture shows water on the field during the flood.'} This goes in the PDF.</p>
        : <p className="small muted">Find flood pictures in step 1 above to add the satellite map and dates. This can wait: report first.</p>}

      <div className="flood-step"><b>Before you report</b></div>
      <ul className="cl-steps small">{steps(c).map((s) => <li key={s.id} className={s.done ? 'done' : ''}><span aria-label={s.done ? 'done' : 'to do'}>{s.done ? '✓' : '○'}</span> {s.text}</li>)}</ul>
      <label className="small cl-check"><input type="checkbox" checked={c.reported} onChange={(e) => set({ reported: e.target.checked })} /> I have reported it</label>
      {c.reported && field('docket', 'Docket no.')}
      <button className="green" disabled={busy} onClick={onPdf}>{busy ? 'Working…' : '⇩ Claim pack (PDF)'}</button>
      <p className="small muted">Flooding of paddy is covered only where your state has notified it. Ask your bank, agriculture office or {HELPLINE}. This pack supports your claim; it does not file it.</p>
      {sure ? <div className="row2"><button className="danger" onClick={() => cs.remove(c.id)}>Delete for good</button><button onClick={() => setSure(false)}>Keep</button></div> : <button className="link" onClick={() => setSure(true)}>Delete this pack</button>}
    </div>
  );
}
