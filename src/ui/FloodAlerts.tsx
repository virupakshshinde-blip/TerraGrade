// Flood tab, part 6: pick saved fields for the daily flood alerts. The site has no server, so the list is copied
// into the GitHub repository's secrets, where the daily job (.github/workflows/flood-alerts.yml) reads it.
import { useState } from 'react';
import { alertList } from '../core/floodAlert';
import type { SavedProject } from '../core/project';
import { tr } from '../core/i18n';
import { trx } from './trx';

const REPO = 'https://github.com/virupakshshinde-blip/TerraGrade';

export function FloodAlerts({ projects }: { projects: SavedProject[] }) {
  const [off, setOff] = useState<string[]>([]); // unticked fields; new saves start ticked
  const [said, setSaid] = useState('');
  const picked = projects.filter((p) => !off.includes(p.name));
  const text = picked.length ? alertList(picked) : '';
  return (
    <div className="ff">
      <div className="flood-step"><b>{tr('6. Daily alerts')}</b><button className="info" title={tr('Every morning a job on GitHub reads this same river forecast for the fields you pick, and sends an email or WhatsApp message when a river is forecast to pass its 2-year flood.')}>i</button></div>
      {!projects.length && <p className="small muted">{tr('Save this field first (Projects), then pick it here.')}</p>}
      {projects.length > 0 && (<>
        <div className="fa-list">
          {projects.map((p) => (
            <label key={p.name} className="small"><input type="checkbox" checked={!off.includes(p.name)} onChange={(e) => { setSaid(''); setOff(e.target.checked ? off.filter((n) => n !== p.name) : [...off, p.name]); }} /> {p.name}</label>
          ))}
        </div>
        <button className="blue" disabled={!text} onClick={() => {
          const no = () => setSaid(tr('This browser blocked copying. Select the list below and copy it by hand.'));
          if (navigator.clipboard) navigator.clipboard.writeText(text).then(() => setSaid(tr('List copied.')), no); else no();
        }}>{tr('Copy field list ({0})', picked.length)}</button>
        {said && <p className="small" role="status">{said}</p>}
        <textarea className="fa-text mono small" readOnly rows={2} value={text} aria-label={tr('Field list for flood alerts')} onFocus={(e) => e.target.select()} />
        <p className="small muted">{trx('Paste it as the secret {0} on {1}. Copy it again after you add or remove a field. {2}', <span className="mono">FLOOD_ALERT_FIELDS</span>, <a href={`${REPO}/settings/secrets/actions`} target="_blank" rel="noreferrer">GitHub</a>, <a href={`${REPO}/blob/main/docs/flood-alerts.md`} target="_blank" rel="noreferrer">{tr('Set up email and WhatsApp')}</a>)}</p>
      </>)}
    </div>
  );
}
