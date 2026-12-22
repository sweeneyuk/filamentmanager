import { useState } from 'react';
import { createPortal } from 'react-dom';
import { Printer } from 'lucide-react';
import Dialog from '../../ui/Dialog';
import Field from '../../ui/Field';
import Button from '../../ui/Button';
import { LAYOUTS, sheets } from '../../lib/labels.js';
import LabelSheet from './LabelSheet';
import './labels.css';

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

function LabelsForm({ views }) {
  const [layoutId, setLayoutId] = useState('small');
  const layout = LAYOUTS.find((l) => l.id === layoutId);
  const pages = sheets(views, layout.perSheet);
  const spare = pages.length * layout.perSheet - views.length;
  return (
    <div className="lb-form">
      <Field label="Labels on each 6 x 4 sheet">
        <select value={layoutId} onChange={(e) => setLayoutId(e.target.value)}>
          {LAYOUTS.map((l) => <option key={l.id} value={l.id}>{l.label}</option>)}
        </select>
      </Field>
      <p className="lb-form__count" role="status">
        {plural(views.length, 'label')} on {plural(pages.length, 'sheet')}.
        {spare > 0 && ` Room for ${spare} more.`}
      </p>
      <div className="lb-preview" role="img" aria-label="Preview of the first sheet">
        <LabelSheet views={pages[0]} layout={layoutId} />
      </div>
      <p className="ui-muted">
        Scanning a label opens that spool at {window.location.origin}. When printing, choose 4 x 6 in paper and 100% scale.
      </p>
      <Button variant="primary" icon={Printer} onClick={() => window.print()}>Print</Button>
      {createPortal(
        <div className="lb-print" aria-hidden="true">
          {pages.map((page) => <LabelSheet key={page[0].id} views={page} layout={layoutId} />)}
        </div>,
        document.body,
      )}
    </div>
  );
}

export default function LabelsDialog({ views, onClose }) {
  const open = views.length > 0;
  return (
    <Dialog open={open} title="Print labels" onClose={onClose} fullScreenOnPhone>
      {open && <LabelsForm views={views} />}
    </Dialog>
  );
}
