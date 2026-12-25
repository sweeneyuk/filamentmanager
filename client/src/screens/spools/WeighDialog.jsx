import { useState } from 'react';
import axios from 'axios';
import Dialog from '../../ui/Dialog';
import Field from '../../ui/Field';
import Button from '../../ui/Button';
import { useAlert } from '../../contexts/AlertContext';
import { weighResult } from '../../lib/weigh.js';
import './WeighDialog.css';

// React's autoFocus runs before the dialog opens; the plain attribute is what showModal() looks for.
const focusOnOpen = (el) => el?.setAttribute('autofocus', '');

function WeighForm({ view, onSaved, onClose }) {
  const { showAlert } = useAlert();
  const { spool } = view;
  const [scale, setScale] = useState('');
  const [empty, setEmpty] = useState(String(spool.empty_weight ?? 250));
  const [saving, setSaving] = useState(false);
  const result = weighResult(spool, scale, empty);

  const submit = async (e) => {
    e.preventDefault();
    if (saving || !result) return;
    setSaving(true);
    try {
      await axios.post(`/api/spools/${spool.id}/weigh`, { scale_weight: Number(scale), empty_weight: Number(empty) });
      onSaved();
      onClose();
      showAlert('Success', `Spool ${spool.id} now has ${result.left} g left.`);
    } catch (err) {
      showAlert('Error', err.response?.data?.error || 'Failed to save the weight.', true);
      setSaving(false);
    }
  };

  return (
    <form className="sp-weigh" onSubmit={submit}>
      <p className="sp-weigh__spool">{view.title}, {view.subtype}, {view.colour}</p>
      <Field label="Weight on the scale (g)" hint="Weigh the whole spool, filament and all.">
        <input type="number" inputMode="decimal" step="any" min="1" value={scale} onChange={(e) => setScale(e.target.value)} ref={focusOnOpen} required />
      </Field>
      <Field label="Empty spool weight (g)" hint="Only change this if your empty spool weighs something else.">
        <input type="number" inputMode="decimal" step="any" min="0" value={empty} onChange={(e) => setEmpty(e.target.value)} required />
      </Field>
      <div className="sp-weigh__result" role="status">
        {result && (
          <>
            <strong>{result.left} g left</strong>
            <span className="ui-muted">The app had {result.before} g.</span>
            {result.belowEmpty && <span className="sp-weigh__note">That is less than the empty spool, so it counts as empty.</span>}
            {result.aboveFull && <span className="sp-weigh__note">That is more than a full spool, so it counts as full.</span>}
          </>
        )}
      </div>
      {view.loaded && <p className="sp-weigh__note">If a print is using this spool, weigh it after the print ends. Otherwise that print is taken off twice.</p>}
      <div className="sp-weigh__foot">
        <Button variant="outline" onClick={onClose}>Cancel</Button>
        <Button variant="primary" type="submit" busy={saving} disabled={!result}>Save weight</Button>
      </div>
    </form>
  );
}

/** Sets what is left on a spool from a scale reading. */
export default function WeighDialog({ view, onSaved, onClose }) {
  return (
    <Dialog open={Boolean(view)} title={view ? `Weigh spool ${view.id}` : 'Weigh spool'} onClose={onClose}>
      {view && <WeighForm key={view.id} view={view} onSaved={onSaved} onClose={onClose} />}
    </Dialog>
  );
}
