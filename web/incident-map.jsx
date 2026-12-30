import { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';

const center = [7.87, 80.77];
const colors = { Critical: '#be172a', High: '#a8440b', Medium: '#89620d', Low: '#147866' };
const tiles = import.meta.env.VITE_MAP_TILE_URL || 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
const attribution = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';

export const hasPublicPin = alert => Number.isFinite(alert.public_lat) && Number.isFinite(alert.public_lng);

// Preserve geographic positions. Offset only overlapping labels and draw a
// connector to the actual point. Recalculate screen-space collisions on zoom.
function arrangeFacilities(map, layer, points, labels) {
  const connectors = L.layerGroup().addTo(layer);
  function layout() {
    connectors.clearLayers();
    const occupied = points.map(p => map.latLngToLayerPoint([p.public_lat, p.public_lng]));
    const centre = map.latLngToLayerPoint(map.getCenter());
    for (const { marker, facility } of labels) {
      const origin = map.latLngToLayerPoint(marker.getLatLng());
      let target = origin;
      const heading = Math.atan2(centre.y - origin.y, centre.x - origin.x);
      for (let i = 0; occupied.some(p => p.distanceTo(target) < 35); i++) {
        const angle = heading + (i % 8) * Math.PI / 4;
        const distance = 38 * (1 + Math.floor(i / 8));
        target = origin.add(L.point(Math.cos(angle), Math.sin(angle)).multiplyBy(distance).round());
      }
      occupied.push(target);
      const offset = target.subtract(origin);
      const anchor = L.point(12, 12).subtract(offset);
      if (!marker.options.icon.options.iconAnchor.equals(anchor)) {
        marker.setIcon(facilityIcon(facility, anchor));
      }
      if (!target.equals(origin)) {
        L.polyline([marker.getLatLng(), map.layerPointToLatLng(target)], {
          color: '#385b72', opacity: 0.85, weight: 1.5, interactive: false,
        }).addTo(connectors);
      }
    }
  }
  layout();
  map.on('zoomend resize', layout);
  return () => map.off('zoomend resize', layout);
}

function facilityIcon(facility, iconAnchor = L.point(12, 12)) {
  return L.divIcon({
    className: 'facility-icon ' + facility.kind.toLowerCase(),
    html: facility.kind[0], iconSize: [24, 24], iconAnchor,
    popupAnchor: L.point(12, 0).subtract(iconAnchor),
  });
}

const noFacilities = [];
export function IncidentMap({ layers, alerts, selectedId, facilities = noFacilities }) {
  const container = useRef(null);
  const mapRef = useRef(null);
  const layerRef = useRef(null);
  const markers = useRef(new Map());
  const [tilesFailed, setTilesFailed] = useState(false);

  useEffect(() => {
    const map = L.map(container.current, { scrollWheelZoom: true, minZoom: 5, zoomAnimation: false }).setView(center, 7);
    const layer = L.layerGroup().addTo(map);
    const basemap = L.tileLayer(tiles, { attribution, maxZoom: 19 });
    basemap.on('tileerror', () => setTilesFailed(true));
    basemap.on('load', () => {
      if (container.current?.querySelector('.leaflet-tile-loaded')) setTilesFailed(false);
    });
    basemap.addTo(map);
    const resize = new ResizeObserver(() => {
      if (mapRef.current === map) map.invalidateSize({ pan: false });
    });
    resize.observe(container.current);
    mapRef.current = map;
    layerRef.current = layer;
    return () => {
      resize.disconnect();
      mapRef.current = null;
      map.remove();
    };
  }, []);

  useEffect(() => {
    const layer = layerRef.current;
    const map = mapRef.current;
    layer.clearLayers();
    markers.current.clear();
    const points = alerts.filter(hasPublicPin);
    points.forEach(alert => {
      const element = document.createElement('div');
      if (alert.route) {
        const label = document.createElement('strong');
        label.textContent = alert.route.title;
        L.polyline(alert.route.points,{weight:5,color:'#087656'}).bindPopup(label).addTo(layer);
        for (const [point,text] of [[alert.route.points[0],'Route start'],[alert.route.points.at(-1),'Destination']])
          L.circleMarker(point,{radius:6,color:'#075b42',fillOpacity:1}).bindTooltip(text).addTo(layer);
      }
      const link = document.createElement('a');
      link.href = `#alert/${alert.id}`;
      link.textContent = `${alert.severity} · ${alert.category} alert`;
      element.append(link);
      if (alert.affected_area) {
        const area = document.createElement('p');
        area.textContent = alert.affected_area;
        element.append(area);
      }
      if (alert.radius) L.circle([alert.public_lat,alert.public_lng], {
        radius:alert.radius * 1000, color:colors[alert.severity], weight:1, interactive:false,
      }).addTo(layer);
      const marker = L.circleMarker([alert.public_lat, alert.public_lng], {
        radius: 9, color: '#fff', weight: 2, fillColor: colors[alert.severity] || '#075ca8', fillOpacity: 1,
      }).bindPopup(element).addTo(layer);
      markers.current.set(alert.id, marker);
    });
    const labels = [];
    for (const facility of facilities) {
      const label = document.createElement('strong');
      label.textContent = facility.kind + ' · ' + facility.name + ' · ' + facility.district;
      const popup = document.createElement('div');
      const status = facility.availability && Date.parse(facility.expires) > Date.now()
        ? facility.availability + ' · Until ' + new Date(facility.expires).toLocaleString('en-LK', {timeZone:'Asia/Colombo'}) + ' (Colombo)'
        : 'Availability unconfirmed.';
      popup.append(label, document.createElement('br'), status);
      if (facility.kind === 'Shelter' && status.startsWith('Availability')) {
        popup.append(document.createElement('br'), 'Confirm opening with local authorities before travelling.');
      }
      for (const [url, title] of [
        [facility.source, facility.kind === 'Shelter' ? 'NDRSC safety centre record' : 'OpenStreetMap record'],
        [facility.coordinates_source, 'School coordinates']
      ]) {
        if (!url) continue;
        if (alert.route) {
        const label = document.createElement('strong');
        label.textContent = alert.route.title;
        L.polyline(alert.route.points,{weight:5,color:'#087656'}).bindPopup(label).addTo(layer);
        for (const [point,text] of [[alert.route.points[0],'Route start'],[alert.route.points.at(-1),'Destination']])
          L.circleMarker(point,{radius:6,color:'#075b42',fillOpacity:1}).bindTooltip(text).addTo(layer);
      }
      const link = document.createElement('a');
        link.href = url;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.textContent = title;
        popup.append(document.createElement('br'), link);
      }
      const icon = facilityIcon(facility);
      const marker = L.marker([facility.lat,facility.lng],{icon,title:label.textContent, zIndexOffset:-500}).addTo(layer).bindPopup(popup);
      labels.push({marker, facility});
      markers.current.set('facility-'+facility.id, marker);
    }
    if (points.length || facilities.length) {
      map.fitBounds([...points.map(item => [item.public_lat, item.public_lng]), ...facilities.map(item => [item.lat,item.lng])], { padding: [24, 24], maxZoom: 10, animate: false });
    } else {
      map.setView(center, 7, { animate: false });
    }
    return arrangeFacilities(map, layer, points, labels);
  }, [alerts, facilities]);

  useEffect(() => {
    if (!layers) return;
    const group=L.layerGroup().addTo(mapRef.current);
    for (const p of [...layers.pending,...layers.units]) {
      const label=document.createElement('span');
      label.textContent=(p.seen?'Unit · ':'Unverified · ')+p.name+' #'+p.incident;
      L.marker([p.lat,p.lng],{icon:L.divIcon({className:'field-dot',iconSize:[28,28],html:p.seen?'U':'?'})}).bindTooltip(label).addTo(group);
    }
    return ()=>group.remove();
  },[layers]);

  useEffect(() => {
    if(selectedId?.path){mapRef.current.fitBounds(selectedId.path,{padding:[25,25],maxZoom:16});return}
    if(selectedId?.point){mapRef.current.setView([selectedId.point.lat,selectedId.point.lng],15);return}
    const marker = markers.current.get(selectedId?.id);
    if (!marker) return;
    mapRef.current.setView(marker.getLatLng(), Math.max(mapRef.current.getZoom(), 10), { animate: false });
    marker.openPopup();
  }, [alerts, facilities, selectedId]);

  return (
    <div className="map-container">
      <div className="incident-map" ref={container} role="region" aria-label="Map of published incident locations" />
      {tilesFailed && <p className="muted" role="status">The map background is unavailable. The incident list is still available.</p>}
    </div>
  );
}

export function PinPicker({ value, onChange, radius = 0 }) {
  const container = useRef(null);
  const map = useRef(null);
  const marker = useRef(null);
  const change = useRef(onChange);
  change.current = onChange;
  useEffect(() => {
    const instance = L.map(container.current,{scrollWheelZoom:true}).setView(center,7);
    map.current = instance;
    L.tileLayer(tiles,{attribution,maxZoom:19}).addTo(instance);
    instance.on('click', e => change.current(e.latlng));
    const resize = new ResizeObserver(() => instance.invalidateSize());
    resize.observe(container.current);
    return () => { resize.disconnect(); instance.remove(); };
  },[]);
  useEffect(() => {
    marker.current?.remove();
    if (!value) return;
    const point = L.marker(value,{draggable:true,icon:L.divIcon({
      className:'selected-point',html:'',iconSize:[22,22],
    })}).addTo(map.current);
    point.on('dragend', () => change.current(point.getLatLng()));
    marker.current = point;
    map.current.setView(value, Math.max(map.current.getZoom(), 14), {animate:false});
  },[value]);
  useEffect(() => {
    if (!value || !(radius > 0 && radius <= 100)) return;
    const circle = L.circle(value, {radius:radius*1000, interactive:false, weight:2}).addTo(map.current);
    map.current.fitBounds(circle.getBounds(), {padding:[12,12],maxZoom:17,animate:false});
    return () => circle.remove();
  },[value,radius]);
  return <div><div ref={container} className="pin-picker" aria-label="Select location" />
    <p className="muted">{value ? value.lat.toFixed(5)+', '+value.lng.toFixed(5)+' · Drag to adjust' : 'Click the map to place a pin.'}</p></div>;
}
