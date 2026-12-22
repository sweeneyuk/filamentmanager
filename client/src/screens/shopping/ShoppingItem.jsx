import { Link } from 'react-router-dom';
import { Ban, Check, ShoppingCart, Undo2 } from 'lucide-react';
import Button from '../../ui/Button';
import FilamentDot from '../../ui/FilamentDot';

export default function ShoppingItem({ item, money, onMark }) {
  const name = `${item.title}, ${item.detail}`;
  const left = item.grams > 0 ? `${item.grams} g left` : 'None left';
  return (
    <li className="sh-item">
      <FilamentDot color={item.color} size={32} />
      <div className="sh-item__text">
        <span className="sh-item__title">{item.title}</span>
        <span>{item.detail}</span>
        <span className="ui-muted">
          {left}{item.ids.length > 1 && ` across ${item.ids.length} spools`}{item.cost > 0 && `, last paid ${money(item.cost)}`}
        </span>
      </div>
      <div className="sh-item__actions">
        {item.status === 'buy' && (
          <>
            {item.url
              ? <Button variant="primary" icon={ShoppingCart} href={item.url} target="_blank" rel="noreferrer" aria-label={`Open store for ${name}`}>Open store</Button>
              : <Link className="ui-btn ui-btn--outline" to={`/inventory?spool=${item.id}`} aria-label={`Add a store link for ${name}`}>Add store link</Link>}
            <Button variant="outline" icon={Check} aria-label={`Mark ${name} as ordered`} onClick={() => onMark(item, 'ordered')}>Ordered</Button>
            <Button variant="ghost" icon={Ban} aria-label={`Don't buy ${name} again`} onClick={() => onMark(item, 'skip')}>Don&apos;t buy again</Button>
          </>
        )}
        {item.status !== 'buy' && (
          <Button variant="outline" icon={Undo2} aria-label={`Put ${name} back on the list`} onClick={() => onMark(item, 'buy')}>Back to list</Button>
        )}
      </div>
    </li>
  );
}
