import { Search, X } from 'lucide-react';
import Button from './Button';
import './FilterBar.css';

/** A search box with drop-down filters. An empty value means "any". */
export default function FilterBar({ searchLabel, search, onSearch, filters, shown, total, noun, onClear }) {
  const active = Boolean(search.trim()) || filters.some((f) => f.value);
  return (
    <div className="ui-filters" role="search">
      <div className="ui-filters__search">
        <Search size={18} aria-hidden="true" />
        <input
          type="search"
          className="ui-input"
          aria-label={searchLabel}
          placeholder={searchLabel}
          value={search}
          onChange={(e) => onSearch(e.target.value)}
        />
      </div>
      {filters.map((f) => (
        <select key={f.label} className="ui-input ui-filters__select" aria-label={f.label} value={f.value} onChange={(e) => f.onChange(e.target.value)}>
          <option value="">{f.any}</option>
          {f.options.map((o) => <option key={o.value ?? o} value={o.value ?? o}>{o.label ?? o}</option>)}
        </select>
      ))}
      {active && (
        <div className="ui-filters__result">
          <span role="status">{shown} of {total} {noun}</span>
          <Button variant="ghost" icon={X} onClick={onClear}>Clear filters</Button>
        </div>
      )}
    </div>
  );
}
