// Flood claim pack: 72-hour countdown, guided photos with place and time, details, and one PDF to keep with the insurance claim.
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Pt } from '../core/grid';
import {
  bestPosition, Claim, ClaimPhoto, clock, daysUnder, dropClaim, HELPLINE, lastWins, listClaims, localStamp, metresOff, MIN_DAYS, newClaim, PhotoKind, photoProblem, PHOTO_KINDS, putClaim,
  readExif, SatDate, steps, waterDates,
} from '../core/claim';
import { dateText, tr } from '../core/i18n';
import { trx } from './trx';
import { askPersistentStorage } from '../core/offline';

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
  if (!blob) throw new Error(tr('the picture could not be read'));
  return { jpeg: new Uint8Array(await blob.arrayBuffer()), w, h };
}

const OPEN_KEY = 'tg.claim.open';
const REOPEN_MS = 3600e3; // after that the farmer may be on another field
const remember = (id: string) => { try { if (id) localStorage.setItem(OPEN_KEY, `${Date.now()} ${id}`); else localStorage.removeItem(OPEN_KEY); } catch { /* storage blocked */ } };
const remembered = () => { try { const [t, id] = (localStorage.getItem(OPEN_KEY) ?? '').split(' '); return id && Date.now() - +t < REOPEN_MS ? id : ''; } catch { return ''; } };

export function useClaims(fieldName: string, boundary: Pt[] | null) {
  const [claims, setClaims] = useState<Claim[]>([]);
  // phones often drop the page while the camera is open: come back to the same pack
  const [openId, setOpen] = useState(remembered);
  const setOpenId = (id: string) => { setOpen(id); remember(id); };
  const [note, setNote] = useState('');
  const [adding, setAdding] = useState(false);
  const [placing, setPlacing] = useState<string[]>([]); // photos still waiting for the phone's place
  const latest = useRef<Claim[]>([]);
  latest.current = claims;
  useEffect(() => { listClaims().then(setClaims, () => setNote(tr('This browser cannot store claims (private window?). Make the PDF before you close the page.'))); }, []);
  const claim = claims.find((c) => c.id === openId) ?? null;

  const saver = useRef(lastWins<Claim>(putClaim, () => setNote(tr('Could not save on this device (storage full?). Make the PDF before you close the page.'))));
  function store(c: Claim) {
    const next = [c, ...latest.current.filter((q) => q.id !== c.id)];
    latest.current = next; setClaims(next);
    saver.current.put(c);
  }
  const change = (id: string, p: Partial<Claim> | ((c: Claim) => Partial<Claim>)) => {
    const c = latest.current.find((q) => q.id === id);
    if (c) { remember(id); store({ ...c, ...(typeof p === 'function' ? p(c) : p), updatedAt: new Date().toISOString() }); }
  };
  function start() {
    if (!boundary) return;
    const c = newClaim(fieldName || tr('My field'), boundary, crypto.randomUUID?.() ?? String(Date.now()), new Date());
    store(c); setOpenId(c.id); setNote('');
    void askPersistentStorage();
  }
  function remove(id: string) {
    latest.current = latest.current.filter((c) => c.id !== id);
    setClaims(latest.current); setOpenId(''); saver.current.drop(id);
    dropClaim(id).catch(() => setNote(tr('Could not delete the claim.')));
  }
  /** `live`: taken with the camera just now, so the phone's own position can stand in for a missing one. */
  async function addPhotos(id: string, kind: PhotoKind, files: File[], live: boolean) {
    setAdding(true); setNote('');
    const bad: string[] = [];
    for (const f of files) {
      if ((latest.current.find((c) => c.id === id)?.photos.length ?? 0) >= MAX_PHOTOS) { setNote(tr('{0} photos is the most one pack holds.', MAX_PHOTOS)); break; }
      try {
        const ex = readExif(await f.slice(0, 512 * 1024).arrayBuffer());
        // on a computer the camera button opens a file chooser: an older file must not get today's place and time
        const fresh = live && Math.abs(Date.now() - f.lastModified) < 3 * 60e3;
        const pos = fresh && ex.lat == null ? bestPosition(navigator.geolocation) : null; // starts now, while the picture is shrunk
        const pic = await shrink(f);
        const p: ClaimPhoto = {
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, kind, ...pic,
          lat: ex.lat, lon: ex.lon, acc: null,
          placeFrom: ex.lat != null ? 'photo' : '',
          at: ex.at || (fresh ? localStamp(new Date(f.lastModified)) : ''), timeFrom: ex.at ? 'photo' : fresh ? 'phone' : '',
        };
        // keep the photo at once: a slow GPS must not hold it back, or lose it if the page closes
        change(id, (c) => ({ photos: [...c.photos, p] }));
        if (pos) {
          setPlacing((l) => [...l, p.id]);
          void pos.then((at) => {
            if (at) change(id, (c) => ({ photos: c.photos.map((q) => (q.id === p.id ? { ...q, lat: at.coords.latitude, lon: at.coords.longitude, acc: Math.round(at.coords.accuracy), placeFrom: 'phone' } : q)) }));
            else setNote(tr('The phone gave no place for the photo. Turn location on, allow it for this page, then take the photo again.'));
            setPlacing((l) => l.filter((q) => q !== p.id));
          });
        }
      } catch { bad.push(f.name); }
    }
    if (bad.length) setNote(tr('Could not read {0}. Use JPEG or PNG photos.', bad.join(', ')));
    setAdding(false);
  }
  return { claims, claim, setOpenId, start, change, remove, addPhotos, adding, placing, note };
}
export type ClaimState = ReturnType<typeof useClaims>;

const when = (d: Date) => dateText(d, { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true });
const day = (d: string) => dateText(new Date(`${d}T00:00`), { day: 'numeric', month: 'short', year: 'numeric' });

function Countdown({ since, reported, now }: { since: string; reported: boolean; now: Date }) {
  const c = clock(since, now);
  if (reported) return <div className="ff-warn w-none" role="status"><b aria-hidden>✓</b><span>{tr('Reported. Keep the docket number and be there for the survey.')}</span></div>;
  if (!c) return null;
  if (c.state === 'future') return <p className="small warn-text">{tr('That time is in the future. Check the date.')}</p>;
  const h = Math.floor(c.hoursLeft), text = h >= 48 ? tr('{0} days {1} hours', Math.floor(h / 24), h % 24) : h >= 1 ? h === 1 ? tr('1 hour') : tr('{0} hours', h) : tr('{0} minutes', Math.max(1, Math.round(c.hoursLeft * 60)));
  return c.state === 'late'
    ? <div className="ff-warn w-q20" role="status"><b aria-hidden>!</b><span>{tr('The 72 hours ended {0}. Call {1} now and ask what you can still do.', when(c.deadline), HELPLINE)}</span></div>
    : <div className={`ff-warn ${c.state === 'soon' ? 'w-q5' : 'w-q2'}`} role="status"><b aria-hidden>!</b><span>{tr('{0} left to report. Do it by {1}.', text, when(c.deadline))}</span></div>;
}

function Thumb({ p, c, n, placing, onKind, onDrop }: { placing: boolean; p: ClaimPhoto; c: Claim; n: number; onKind: (k: PhotoKind) => void; onDrop: () => void }) {
  const [url, setUrl] = useState('');
  useEffect(() => { const u = URL.createObjectURL(new Blob([p.jpeg as BlobPart], { type: 'image/jpeg' })); setUrl(u); return () => URL.revokeObjectURL(u); }, [p.jpeg]);
  const bad = photoProblem(p, c), off = p.lat != null && p.lon != null ? metresOff(p.lon, p.lat, c.boundary) : NaN;
  return (
    <div className="cl-photo">
      {url && <img src={url} alt={tr('Photo {0}', n)} />}
      <div className="cl-meta small">
        <div className="row-sb"><b>{n}.</b><select aria-label={tr('Photo {0} shows', n)} value={p.kind} onChange={(e) => onKind(e.target.value as PhotoKind)}>{PHOTO_KINDS.map((k) => <option key={k.kind} value={k.kind}>{tr(k.name)}</option>)}</select><button className="link" aria-label={tr('Remove photo {0}', n)} onClick={onDrop}>{tr('Remove')}</button></div>
        {p.at && <div className="muted">{when(new Date(p.at))}</div>}
        {!bad && p.lat != null && <div className="muted">{off > 0 ? tr('{0} m from the field', Math.round(off)) : tr('In the field')}{p.acc != null ? ` (±${p.acc} m)` : ''}</div>}
        {placing ? <div className="muted" role="status">{tr('Finding this spot, stay here a moment…')}</div> : bad && <div className="warn-text">{bad}</div>}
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
      <div className="flood-step"><b>{tr('Insurance claim pack (India)')}</b><button className="info" title={tr('For PMFBY crop insurance. Counts down the 72 hours, collects photos with place and time, and makes one PDF. You still report the loss in the official Crop Insurance App.')}>i</button></div>
      <p className="small muted">{tr('Field flooded and insured under PMFBY? Collect the proof here, then report it in the official Crop Insurance App within 72 hours.')}</p>
      <button className="blue" disabled={!canStart} onClick={cs.start}>{tr('Start a claim pack')}</button>
      {cs.claims.map((q) => <button key={q.id} className="cr-patch" onClick={() => cs.setOpenId(q.id)}><b>{q.field}</b><span className="small muted">{`${q.since ? day(q.since.slice(0, 10)) : tr('no date yet')} · ${q.photos.length === 1 ? tr('1 photo') : tr('{0} photos', q.photos.length)}`}</span></button>)}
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
      <div className="flood-step"><b>{tr('Claim pack: {0}', c.field)}</b><button className="link cl-back" onClick={() => cs.setOpenId('')}>{tr('Back')}</button></div>
      <Countdown since={c.since} reported={c.reported} now={now} />

      <label className="cl-row"><span>{tr('Water came in')}</span><input type="datetime-local" value={c.since} max={localStamp(now)} onChange={(e) => set({ since: e.target.value })} /></label>
      <label className="cl-row"><span>{tr('Water left')}</span><input type="date" value={c.until} min={c.since.slice(0, 10)} onChange={(e) => set({ until: e.target.value })} /></label>
      <label className="cl-row"><span>{tr('Cause')}</span><select value={c.cause} onChange={(e) => set({ cause: e.target.value as Claim['cause'] })}><option value="natural">{tr('Rain, river, cyclone, tide')}</option><option value="manmade">{tr('Dam release, broken bund, blocked drain')}</option></select></label>
      {Number.isFinite(d) && d < MIN_DAYS && <p className="small muted">{tr('The paddy procedure looks for at least {0} days under water before a survey. Report within 72 hours anyway, and take a photo each day.', MIN_DAYS)}</p>}

      <div className="flood-step"><b>{tr('Photos')}</b><button className="info" title={tr('Photos stay on this phone. Take the same photos inside the official app too: it needs its own.')}>i</button></div>
      <div className="cl-kinds" role="group" aria-label={tr('What the photo shows')}>{PHOTO_KINDS.filter((k) => k.kind !== 'letter' || c.cause === 'manmade').map((k) => (
        <button key={k.kind} className={kind === k.kind ? 'on' : ''} aria-pressed={kind === k.kind} onClick={() => setKind(k.kind)}>{c.photos.some((p) => p.kind === k.kind) ? '✓ ' : ''}{tr(k.name)}</button>))}</div>
      <p className="small muted">{tr(K.hint)}</p>
      <div className="row2 cl-add">
        <label className="tool-file cl-btn main">{cs.adding ? tr('Adding…') : tr('Take photo')}<input type="file" accept="image/*" capture="environment" aria-label={tr('Take photo')} disabled={cs.adding} onChange={pick(true)} /></label>
        <label className="tool-file cl-btn">{trx('From gallery{0}', <input type="file" accept="image/*" multiple aria-label={tr('Photos from gallery')} disabled={cs.adding} onChange={pick(false)} />)}</label>
      </div>
      {cs.note && <p className="small warn-text">{cs.note}</p>}
      {c.photos.map((p, k) => <Thumb key={p.id} placing={cs.placing.includes(p.id)} p={p} c={c} n={k + 1} onKind={(v) => cs.change(c.id, (q) => ({ photos: q.photos.map((o) => (o.id === p.id ? { ...o, kind: v } : o)) }))} onDrop={() => cs.change(c.id, (q) => ({ photos: q.photos.filter((o) => o.id !== p.id) }))} />)}

      <div className="flood-step"><b>{tr('Details')}</b><button className="info" title={tr('Kept on this device only. TerraGrade does not ask for Aadhaar or bank numbers; give those only in the official app or at your bank.')}>i</button></div>
      {field('field', tr('Field name'))}{field('farmer', tr('Farmer'))}{field('village', tr('Village, district'))}{field('survey', tr('Survey / khasra no.'))}{field('policy', tr('Policy or application no.'))}{field('crop', tr('Crop'))}
      <label className="cl-row"><span>{tr('Sown or planted')}</span><input type="date" value={c.sown} onChange={(e) => set({ sown: e.target.value })} /></label>
      <label className="cl-notes small">{trx('Notes{0}', <textarea rows={2} maxLength={600} value={c.notes} onChange={(e) => set({ notes: e.target.value })} />)}</label>

      <div className="flood-step"><b>{tr('Satellite')}</b></div>
      {seen && (seen.wet.length || seen.dry.length)
        ? <p className="small">{tr('{0} This goes in the PDF.', seen.wet.length ? tr('Water on the field on {0} clear date{1}: {2}{3}.', seen.wet.length, seen.wet.length > 1 ? 's' : '', seen.wet.slice(0, 6).map((r) => day(r.date)).join(', '), seen.wet.length > 6 ? '…' : '') : tr('No clear picture shows water on the field during the flood.'))}</p>
        : <p className="small muted">{tr('Find flood pictures in step 1 above to add the satellite map and dates. This can wait: report first.')}</p>}

      <div className="flood-step"><b>{tr('Before you report')}</b></div>
      <ul className="cl-steps small">{steps(c).map((s) => <li key={s.id} className={s.done ? 'done' : ''}><span aria-label={s.done ? tr('done') : tr('to do')}>{s.done ? '✓' : '○'}</span> {tr(s.text, HELPLINE)}</li>)}</ul>
      <label className="small cl-check">{trx('{0} I have reported it', <input type="checkbox" checked={c.reported} onChange={(e) => set({ reported: e.target.checked })} />)}</label>
      {c.reported && field('docket', tr('Docket no.'))}
      <button className="green" disabled={busy} onClick={onPdf}>{busy ? tr('Working…') : tr('⇩ Claim pack (PDF)')}</button>
      <p className="small muted">{tr('Flooding of paddy is covered only where your state has notified it. Ask your bank, agriculture office or {0}. This pack supports your claim; it does not file it.', HELPLINE)}</p>
      {sure ? <div className="row2"><button className="danger" onClick={() => cs.remove(c.id)}>{tr('Delete for good')}</button><button onClick={() => setSure(false)}>{tr('Keep')}</button></div> : <button className="link" onClick={() => setSure(true)}>{tr('Delete this pack')}</button>}
    </div>
  );
}
