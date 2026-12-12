import { useEffect, useState } from 'react';
import axios from 'axios';
import Field from '../../ui/Field';
import { catalogFill, findByName, lineSummary } from '../../lib/catalog.js';

/**
 * "Start from catalogue": pick a brand, product line and colour, and the spool form
 * fills in brand, material, subtype, colour, weights and (in pounds) cost.
 * A brand or material the app doesn't have yet is created on the way.
 */
export default function CatalogPicker({ open, brands, materials, currency, onApply, onListsChanged, onError }) {
  const [catBrands, setCatBrands] = useState([]);
  const [brand, setBrand] = useState('');
  const [lines, setLines] = useState([]);
  const [lineId, setLineId] = useState('');
  const [colourName, setColourName] = useState('');
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!open) return;
    setBrand(''); setLines([]); setLineId(''); setColourName('');
    axios.get('/api/catalog/brands')
      .then((res) => { setCatBrands(res.data || []); setFailed(false); })
      .catch(() => setFailed(true));
  }, [open]);

  const line = lines.find((l) => String(l.id) === String(lineId)) || null;

  const pickBrand = async (name) => {
    setBrand(name); setLineId(''); setColourName(''); setLines([]);
    if (!name) return;
    try {
      const res = await axios.get('/api/catalog/lines', { params: { brand: name } });
      setLines(res.data || []);
    } catch {
      onError?.('Could not load that brand from the catalogue.');
    }
  };

  const ensure = async (list, name, url, body) => {
    const found = findByName(list, name);
    if (found) return { id: found.id, created: false };
    const res = await axios.post(url, body);
    return { id: res.data.id, created: true };
  };

  const pickLine = async (id) => {
    setLineId(id); setColourName('');
    const l = lines.find((x) => String(x.id) === String(id));
    if (!l) return;
    try {
      const b = await ensure(brands, l.brand, '/api/brands', { name: l.brand, default_empty_weight: l.spool_weight || 250 });
      const m = await ensure(materials, l.material, '/api/materials', { name: l.material });
      if (b.created || m.created) onListsChanged?.();
      onApply({ brand_id: b.id, material_id: m.id, ...catalogFill(l, null, currency) }, l.brand);
    } catch {
      onError?.('Could not add that brand or material.');
    }
  };

  const pickColour = (name) => {
    setColourName(name);
    const c = line?.colours?.find((x) => x.name === name);
    if (c) onApply({ color_name: c.name, ...(c.hex ? { color: c.hex } : {}) });
  };

  if (failed) return null;

  return (
    <fieldset>
      <legend>Start from catalogue (optional)</legend>
      <div className="sp-form__grid">
        <Field label="Catalogue brand">
          <select value={brand} onChange={(e) => pickBrand(e.target.value)}>
            <option value="">Choose a brand</option>
            {catBrands.map((b) => <option key={b.name} value={b.name}>{b.name}</option>)}
          </select>
        </Field>
        <Field label="Product line" hint={lineSummary(line) || undefined}>
          <select value={lineId} onChange={(e) => pickLine(e.target.value)} disabled={!lines.length}>
            <option value="">{brand ? 'Choose a line' : 'Choose a brand first'}</option>
            {lines.map((l) => <option key={l.id} value={l.id}>{l.line}</option>)}
          </select>
        </Field>
        <Field label="Catalogue colour">
          <select value={colourName} onChange={(e) => pickColour(e.target.value)} disabled={!line?.colours?.length}>
            <option value="">{line?.colours?.length ? 'Choose a colour' : 'No colours listed'}</option>
            {(line?.colours || []).map((c) => <option key={c.name} value={c.name}>{c.hex ? `${c.name} (${c.hex})` : c.name}</option>)}
          </select>
        </Field>
      </div>
    </fieldset>
  );
}
