import FilamentRing from '../../ui/FilamentRing';
import FilamentDot from '../../ui/FilamentDot';
import { slotLabel } from './text';

/** One AMS slot. The weight notice is its own button, so it sits beside the slot button, not inside it. */
export default function SlotButton({ view, onOpen, onWeigh }) {
  const classes = ['ps-slot', `is-${view.kind}`, view.feeding ? 'is-feeding' : view.inUse ? 'is-in-use' : ''].join(' ');
  return (
    <div className={classes}>
      <button type="button" className="ps-slot__open" aria-label={slotLabel(view)} onClick={onOpen}>
        <FilamentRing color={view.kind === 'assigned' ? view.hex : null} fraction={view.fraction} size={68} hole={0.65}>
          <span className="ps-slot__num">{view.number}</span>
        </FilamentRing>
        {view.kind === 'assigned' && (
          <>
            <span className="ps-slot__grams">{Math.round(view.grams)} g</span>
            <span className="ps-slot__mat">{view.material || 'Unknown'}</span>
            {view.stock === 'low' && <span className="ps-slot__flag is-low">Low stock</span>}
            {view.stock === 'out' && <span className="ps-slot__flag is-out">Ran out</span>}
          </>
        )}
        {view.kind === 'unassigned' && (
          <>
            <span className="ps-slot__grams ps-slot__reported">
              {view.hex && <FilamentDot color={view.hex} size={12} />}
              {view.material || 'Filament'}
            </span>
            <span className="ps-slot__mat">Not assigned</span>
          </>
        )}
        {view.kind === 'empty' && <span className="ps-slot__mat">Empty</span>}
      </button>
      {view.drift && (
        <button
          type="button"
          className="ps-slot__weigh"
          aria-label={`Check weight, weigh spool ${view.spool.id}`}
          title={`App: ${view.drift.appGrams} g, AMS: ${view.drift.amsGrams} g`}
          onClick={() => onWeigh(view.spool.id)}
        >
          <span className="ps-slot__flag is-drift">Check weight</span>
        </button>
      )}
    </div>
  );
}
