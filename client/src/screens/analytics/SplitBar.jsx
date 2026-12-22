/** One bar split into parts, with every part named underneath. */
export default function SplitBar({ parts }) {
  return (
    <div className="an-split">
      <div className="an-split__bar" aria-hidden="true">
        {parts.filter((p) => p.value > 0).map((p) => <span key={p.name} className={`an-tone-${p.tone}`} style={{ '--part': p.value }} />)}
      </div>
      <ul className="an-split__key">
        {parts.map((p) => <li key={p.name}><span className={`an-key an-tone-${p.tone}`} aria-hidden="true" />{p.name} {p.text}</li>)}
      </ul>
    </div>
  );
}
