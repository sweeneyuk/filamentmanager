import { Pencil, QrCode, Scale, ShoppingCart } from 'lucide-react';
import SidePanel from '../../ui/SidePanel';
import Button from '../../ui/Button';
import FilamentRing from '../../ui/FilamentRing';

/** What a scanned label opens: one spool with the things you'd want while holding it. */
export default function SpoolPanel({ id, view, actions, onEdit, onClose }) {
  const go = (action) => () => { onClose(); action(view.spool); };
  return (
    <SidePanel
      open={id != null}
      title={view ? view.title : `Spool ${id}`}
      onClose={onClose}
      footer={view && (
        <>
          <Button variant="primary" icon={Scale} onClick={go(actions.weigh)}>Weigh</Button>
          <Button variant="outline" icon={Pencil} onClick={go(onEdit)}>Edit</Button>
          <Button variant="outline" icon={QrCode} onClick={go(actions.printLabel)}>Print label</Button>
          {view.restock && <Button variant="outline" icon={ShoppingCart} href={view.restock} target="_blank" rel="noreferrer">Restock</Button>}
        </>
      )}
    >
      {!view && <p>This spool isn&apos;t in the app any more.</p>}
      {view && (
        <div className="sp-scan">
          <FilamentRing color={view.spool.color} fraction={view.fraction} size={160} hole={0.66}>
            <span className="sp-scan__grams">{view.stock === 'out' ? '0 g' : `${view.grams} g`}</span>
          </FilamentRing>
          <dl className="sp-scan__facts">
            <div><dt>Spool</dt><dd>#{view.id}</dd></div>
            <div><dt>Type</dt><dd>{view.subtype}</dd></div>
            <div><dt>Colour</dt><dd>{view.colour}</dd></div>
            <div><dt>Location</dt><dd>{view.location || 'No location'}</dd></div>
            <div><dt>Last used</dt><dd>{view.lastUsed}</dd></div>
            {view.archived && <div><dt>Status</dt><dd>Archived</dd></div>}
          </dl>
        </div>
      )}
    </SidePanel>
  );
}
