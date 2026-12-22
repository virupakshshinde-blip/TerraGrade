// Flood tab, part 6: pick saved fields for the daily flood alerts. The site has no server, so the list is copied
// into the GitHub repository's secrets, where the daily job (.github/workflows/flood-alerts.yml) reads it.
import { useState } from 'react';
import { alertList } from '../core/floodAlert';
import type { SavedProject } from '../core/project';

const REPO = 'https://github.com/virupakshshinde-blip/TerraGrade';

export function FloodAlerts({ projects }: { projects: SavedProject[] }) {
  const [off, setOff] = useState<string[]>([]); // unticked fields; new saves start ticked
  const [said, setSaid] = useState('');
  const picked = projects.filter((p) => !off.includes(p.name));
  const text = picked.length ? alertList(picked) : '';
  return (
    <div className="ff">
      <div className="flood-step"><b>6. Daily alerts</b><button className="info" title="Every morning a job on GitHub reads this same river forecast for the fields you pick, and sends an email or WhatsApp message when a river is forecast to pass its 2-year flood.">i</button></div>
      {!projects.length && <p className="small muted">Save this field first (Projects), then pick it here.</p>}
      {projects.length > 0 && (<>
        <div className="fa-list">
          {projects.map((p) => (
            <label key={p.name} className="small"><input type="checkbox" checked={!off.includes(p.name)} onChange={(e) => { setSaid(''); setOff(e.target.checked ? off.filter((n) => n !== p.name) : [...off, p.name]); }} /> {p.name}</label>
          ))}
        </div>
        <button className="blue" disabled={!text} onClick={() => {
          const no = () => setSaid('This browser blocked copying. Select the list below and copy it by hand.');
          if (navigator.clipboard) navigator.clipboard.writeText(text).then(() => setSaid('List copied.'), no); else no();
        }}>Copy field list ({picked.length})</button>
        {said && <p className="small" role="status">{said}</p>}
        <textarea className="fa-text mono small" readOnly rows={2} value={text} aria-label="Field list for flood alerts" onFocus={(e) => e.target.select()} />
        <p className="small muted">Paste it as the secret <span className="mono">FLOOD_ALERT_FIELDS</span> on <a href={`${REPO}/settings/secrets/actions`} target="_blank" rel="noreferrer">GitHub</a>. Copy it again after you add or remove a field. <a href={`${REPO}/blob/main/docs/flood-alerts.md`} target="_blank" rel="noreferrer">Set up email and WhatsApp</a></p>
      </>)}
    </div>
  );
}
