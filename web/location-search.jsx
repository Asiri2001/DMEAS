import { useEffect, useState } from 'react';

export function coordinates(text) {
  const match = text?.match(/^\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*$/);
  if (!match) return null;
  const lat = Number(match[1]), lng = Number(match[2]);
  return lat >= 5 && lat <= 10 && lng >= 79 && lng <= 83 ? {lat,lng} : null;
}

// A search result replaces the query. Moving the pin keeps a typed landmark.
export function locationText(current, point) {
  if (point.name) return point.name;
  if (current.trim() && !coordinates(current)) return current;
  return point.lat.toFixed(5) + ', ' + point.lng.toFixed(5);
}

function normal(text) {
  return text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/[^\p{L}\p{M}\d]+/gu,' ').trim();
}

export function PlaceSearch({district, query, onSelect}) {
  const [index, setIndex] = useState(null);
  useEffect(() => {
    if (!district) return;
    const controller = new AbortController();
    fetch('/api/places/' + district.replaceAll(' ', '-'), {signal:controller.signal})
      .then(r => { if (!r.ok) throw Error(); return r.json(); })
      .then(data => setIndex({district, rows:data.map(([name,lat,lng]) => ({name,lat,lng,key:normal(name)}))}))
      .catch(() => { if (!controller.signal.aborted) setIndex({district, failed:true}); });
    return () => controller.abort();
  }, [district]);

  if (!district || query.trim().length < 2 || coordinates(query)) return null;
  if (index?.district !== district) return <p role="status">Loading places…</p>;
  if (index.failed) return <p role="status">Search unavailable. Enter a landmark or use the map.</p>;
  const raw = normal(query);
  const cleaned = raw.replace(normal(district),' ').replace(/\b(junction|near|road|street|temple|school|hospital|district|town|bus|stand)\b/g,' ').trim().replace(/ +/g,' ');
  const term = cleaned || raw;
  const results = term.length < 2 ? [] : index.rows.filter(p => p.key.includes(term))
    .sort((a,b) => a.key.indexOf(term)-b.key.indexOf(term) || a.key.length-b.key.length).slice(0,5);
  return <div>
    <p role="status">{results.length ? 'Choose an approximate location, then adjust the pin.' : 'No match. Try the nearest town or place a pin manually.'}</p>
    {results.map(({name,lat,lng}) => <button key={[name,lat,lng].join(':')} className="secondary" type="button"
      style={{display:'block',width:'100%',marginBottom:6,whiteSpace:'normal'}}
      onClick={() => onSelect({name,lat,lng})}>{name} · {district} ({lat}, {lng})</button>)}
    <small>Places from <a href="https://www.geonames.org/" target="_blank" rel="noreferrer">GeoNames</a> · <a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a> · filtered and rounded</small>
  </div>;
}
