import { qrPath, spoolUrl } from '../../lib/labels.js';

function Label({ view }) {
  const { path, size } = qrPath(spoolUrl(window.location.origin, view.id));
  return (
    <div className="lb-label">
      <svg className="lb-label__qr" viewBox={`0 0 ${size} ${size}`} shapeRendering="crispEdges" aria-hidden="true">
        <path d={path} fill="currentColor" />
      </svg>
      <div className="lb-label__text">
        <span className="lb-label__id">#{view.id}</span>
        <span className="lb-label__title">{view.title}</span>
        <span>{view.subtype}</span>
        <span className="lb-label__colour">{view.colour}</span>
      </div>
    </div>
  );
}

/** One 4 x 6 inch sheet. Sizes are in --lb-in, an inch on paper and less in the preview. */
export default function LabelSheet({ views, layout }) {
  return (
    <div className={`lb-sheet lb-sheet--${layout}`}>
      {views.map((v) => <Label key={v.id} view={v} />)}
    </div>
  );
}
